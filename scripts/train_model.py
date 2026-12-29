"""Train the small interval-volume model used by the WFM Coverage Agent page.

Input: a training table exported from the page (one row per interval, columns
as in js/learn.js). Output: model.json, which the page loads and runs in the
browser with no server, no upload and no Python.

Numpy only, so the same code runs in Colab, on a laptop, or here.

    python3 scripts/train_model.py --csv training.csv --out model.json
"""

import argparse
import csv
import io
import json
import math
import sys
from datetime import date

import numpy as np

COLUMNS = [
    "date",
    "day_of_week",
    "day_index",
    "interval_start",
    "interval_time",
    "volume",
    "aht_sec",
    "heads",
    "shrinkage_pct",
    "absence_pct",
]

DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

# Must match FEATURE_NAMES in js/learn.js, in the same order.
FEATURE_NAMES = [
    "dow_0",
    "dow_1",
    "dow_2",
    "dow_3",
    "dow_4",
    "dow_5",
    "dow_6",
    "sin1",
    "cos1",
    "sin2",
    "cos2",
    "sin3",
    "cos3",
    "aht",
    "shrinkage",
    "absence",
]

FORMAT = "wfm-volume-model/1"


def num(value, fallback=0.0):
    if value is None or value == "":
        return fallback
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback


def day_index(row):
    raw = row.get("day_index")
    if raw not in (None, ""):
        try:
            return int(float(raw))
        except ValueError:
            pass
    stamp = str(row.get("date") or "").strip()
    try:
        return date.fromisoformat(stamp).weekday()
    except ValueError:
        return None


def feature_vector(row):
    """Day of week one-hot, three time-of-day harmonics, AHT and shrinkage parts.

    Planned heads are left out on purpose: in a plan they are derived from the
    volume being predicted, so using them would leak the answer.
    """
    dow = day_index(row)
    minutes = num(row.get("interval_start"))
    t = (minutes / 1440.0) * math.pi * 2
    x = [0.0] * 7
    if dow is not None and 0 <= dow <= 6:
        x[dow] = 1.0
    for k in (1, 2, 3):
        x.append(math.sin(k * t))
        x.append(math.cos(k * t))
    x.append(num(row.get("aht_sec"), 300.0) / 300.0)
    x.append(num(row.get("shrinkage_pct"), 30.0) / 100.0)
    x.append(num(row.get("absence_pct"), 5.0) / 100.0)
    return x


def parse_csv(text):
    reader = csv.DictReader(io.StringIO(text.lstrip("\ufeff")))
    rows = []
    for raw in reader:
        if not raw:
            continue
        volume = num(raw.get("volume"), None if raw.get("volume") in (None, "") else 0.0)
        if raw.get("volume") in (None, ""):
            continue
        row = {k: (raw.get(k) if raw.get(k) is not None else "") for k in COLUMNS}
        row["volume"] = volume
        rows.append(row)
    return rows


def usable(rows):
    return [r for r in rows if day_index(r) is not None and num(r.get("volume"), -1) >= 0]


def split_by_day(rows, holdout_fraction=0.2):
    """Hold out whole days at the end of the period, never single rows.

    Shuffling intervals would put intervals from the same day on both sides and
    report an accuracy the model would never see in real use.
    """
    days = sorted({str(r.get("date") or "") for r in rows})
    if len(days) < 5:
        raise SystemExit("I need at least five days of data to hold a test set out. Export more history.")
    cut = max(1, int(round(len(days) * holdout_fraction)))
    test_days = set(days[-cut:])
    train = [r for r in rows if str(r.get("date") or "") not in test_days]
    test = [r for r in rows if str(r.get("date") or "") in test_days]
    return train, test


def train(rows, hidden=12, epochs=900, lr=0.02, seed=1, holdout_fraction=0.2, verbose=True):
    rows = usable(rows)
    train_rows, test_rows = split_by_day(rows, holdout_fraction)
    X = np.array([feature_vector(r) for r in train_rows], dtype=np.float64)
    y = np.log1p(np.array([num(r["volume"]) for r in train_rows], dtype=np.float64))

    mean = X.mean(axis=0)
    std = X.std(axis=0)
    std[std < 1e-9] = 1.0
    Xn = (X - mean) / std

    rng = np.random.default_rng(seed)
    n_in = Xn.shape[1]
    W1 = rng.normal(0, 1 / math.sqrt(n_in), size=(n_in, hidden))
    b1 = np.zeros(hidden)
    W2 = rng.normal(0, 1 / math.sqrt(hidden), size=(hidden, 1))
    b2 = np.zeros(1)
    params = [W1, b1, W2, b2]
    m = [np.zeros_like(p) for p in params]
    v = [np.zeros_like(p) for p in params]
    beta1, beta2, eps = 0.9, 0.999, 1e-8

    n = len(train_rows)
    batch = min(256, n)
    for epoch in range(1, epochs + 1):
        order = rng.permutation(n)
        for start in range(0, n, batch):
            idx = order[start : start + batch]
            xb, yb = Xn[idx], y[idx].reshape(-1, 1)
            h_pre = xb @ W1 + b1
            h = np.tanh(h_pre)
            out = h @ W2 + b2
            d_out = (out - yb) * (2.0 / len(idx))
            gW2 = h.T @ d_out
            gb2 = d_out.sum(axis=0)
            d_h = (d_out @ W2.T) * (1 - h**2)
            gW1 = xb.T @ d_h
            gb1 = d_h.sum(axis=0)
            grads = [gW1, gb1, gW2, gb2]
            for i, g in enumerate(grads):
                m[i] = beta1 * m[i] + (1 - beta1) * g
                v[i] = beta2 * v[i] + (1 - beta2) * (g**2)
                mh = m[i] / (1 - beta1**epoch)
                vh = v[i] / (1 - beta2**epoch)
                params[i] -= lr * mh / (np.sqrt(vh) + eps)
        if verbose and epoch % 150 == 0:
            pred = np.expm1(np.tanh(Xn @ W1 + b1) @ W2 + b2).ravel()
            actual = np.expm1(y)
            print(f"  epoch {epoch:4d}  train WAPE {wape(actual, pred):5.1f}%")

    model = {
        "format": FORMAT,
        "target": "volume",
        "target_transform": "log1p",
        "features": FEATURE_NAMES,
        "normalize": {"mean": mean.tolist(), "std": std.tolist()},
        "layers": [
            {"w": W1.tolist(), "b": b1.tolist()},
            {"w": W2.tolist(), "b": b2.tolist()},
        ],
        "activations": ["tanh", "linear"],
    }
    model["metrics"] = evaluate(model, test_rows)
    model["metrics"]["train_rows"] = len(train_rows)
    model["metrics"]["test_rows"] = len(test_rows)
    model["metrics"]["test_days"] = sorted({str(r.get("date") or "") for r in test_rows})
    return model, train_rows, test_rows


def predict(model, row):
    x = np.array(feature_vector(row), dtype=np.float64)
    mean = np.array(model["normalize"]["mean"])
    std = np.array(model["normalize"]["std"])
    std = np.where(std == 0, 1.0, std)
    a = (x - mean) / std
    for layer, act in zip(model["layers"], model["activations"]):
        a = a @ np.array(layer["w"]) + np.array(layer["b"])
        if act == "tanh":
            a = np.tanh(a)
    out = float(a[0]) if np.ndim(a) else float(a)
    return max(0.0, math.expm1(out))


def wape(actual, predicted):
    total = float(np.sum(np.abs(actual)))
    if total == 0:
        return 0.0
    return float(np.sum(np.abs(np.array(predicted) - np.array(actual))) / total * 100)


def evaluate(model, rows):
    rows = usable(rows)
    if not rows:
        return {"n": 0, "mae": 0.0, "wape": 0.0, "r2": 0.0, "bias": 0.0}
    actual = np.array([num(r["volume"]) for r in rows], dtype=np.float64)
    predicted = np.array([predict(model, r) for r in rows], dtype=np.float64)
    resid = predicted - actual
    ss_res = float(np.sum(resid**2))
    ss_tot = float(np.sum((actual - actual.mean()) ** 2))
    return {
        "n": len(rows),
        "mae": round(float(np.mean(np.abs(resid))), 2),
        "wape": round(wape(actual, predicted), 1),
        "r2": round(1 - ss_res / ss_tot, 3) if ss_tot > 0 else 0.0,
        "bias": round(float(np.mean(resid)), 2),
        "peak_error_pct": round(
            float(np.mean(np.abs(resid[actual >= np.quantile(actual, 0.9)]) / np.maximum(actual[actual >= np.quantile(actual, 0.9)], 1)) * 100), 1
        ),
    }


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--csv", required=True, help="training table exported from the page")
    ap.add_argument("--out", default="model.json", help="where to write the model")
    ap.add_argument("--epochs", type=int, default=900)
    ap.add_argument("--hidden", type=int, default=12)
    ap.add_argument("--lr", type=float, default=0.02)
    ap.add_argument("--seed", type=int, default=1)
    args = ap.parse_args(argv)

    with open(args.csv, "r", encoding="utf-8-sig") as fh:
        rows = parse_csv(fh.read())
    if not rows:
        raise SystemExit("The CSV has no rows with a volume.")
    print(f"{len(rows)} intervals, {len({r.get('date') for r in rows})} days, {len(usable(rows))} usable")

    model, train_rows, test_rows = train(
        rows, hidden=args.hidden, epochs=args.epochs, lr=args.lr, seed=args.seed
    )
    m = model["metrics"]
    print()
    print(f"held-out days: {m['test_days'][0]} .. {m['test_days'][-1]} ({len(m['test_days'])} days, {m['test_rows']} intervals)")
    print(f"  MAE   {m['mae']} calls per interval")
    print(f"  WAPE  {m['wape']}%")
    print(f"  R2    {m['r2']}")
    print(f"  bias  {m['bias']} calls per interval (positive = over-forecast)")
    print(f"  worst decile error {m['peak_error_pct']}%")
    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(model, fh, separators=(",", ":"))
    size = len(json.dumps(model, separators=(",", ":")))
    print(f"\nwrote {args.out} ({size / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
