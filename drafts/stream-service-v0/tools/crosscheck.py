#!/usr/bin/env python3
"""Cross-check the schema, catalog and fixtures with python-jsonschema, an
implementation independent of src/jsonschema.ts. Offline: local $refs only.

  python3 tools/crosscheck.py

Valid fixtures and catalog entries must pass the schema. Invalid fixtures
marked "layer": "schema" must fail it with an error containing "error";
fixtures marked "layer": "rules" must pass the schema (the TypeScript rules
layer is what rejects them), which proves each layer catches what it claims.
"""
import importlib.metadata
import json
import pathlib
import sys

try:
    import jsonschema
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError:  # pragma: no cover
    print("skip: python jsonschema is not installed")
    sys.exit(0)

ROOT = pathlib.Path(__file__).resolve().parent.parent
schema = json.loads((ROOT / "schema" / "stream-service-v0.schema.json").read_text())
Draft202012Validator.check_schema(schema)
validator = Draft202012Validator(schema, format_checker=FormatChecker())

failures = []
counts = {"catalog": 0, "valid": 0, "invalid-schema": 0, "invalid-rules": 0, "well-known": 0}


def messages(doc):
    return [e.message for e in validator.iter_errors(doc)]


for path in sorted((ROOT / "catalog").glob("*.json")):
    if path.name == "index.json":
        continue
    errs = messages(json.loads(path.read_text()))
    counts["catalog"] += 1
    if errs:
        failures.append(f"catalog/{path.name}: {errs[0]}")

wk = ROOT / "well-known" / ".well-known" / "stream-service.json"
if wk.exists():
    counts["well-known"] += 1
    errs = messages(json.loads(wk.read_text()))
    if errs:
        failures.append(f"well-known: {errs[0]}")

manifest = json.loads((ROOT / "fixtures" / "manifest.json").read_text())
for rel in manifest["suites"]["valid"]["files"]:
    fx = json.loads((ROOT / "fixtures" / rel).read_text())
    counts["valid"] += 1
    errs = messages(fx["service"])
    if errs:
        failures.append(f"{rel}: expected valid, got {errs[0]}")

for rel in manifest["suites"]["invalid"]["files"]:
    fx = json.loads((ROOT / "fixtures" / rel).read_text())
    errs = messages(fx["service"])
    if fx.get("mode") == "reader":
        counts.setdefault("invalid-reader", 0)
        counts["invalid-reader"] += 1
        # Reader mode tolerates unknown fields, so a strict schema run must flag the field.
        if not any(fx["python_error"] in m for m in errs):
            failures.append(f"{rel}: strict schema should flag the unknown field, got {errs[:2]}")
    elif fx.get("layer") == "schema":
        counts["invalid-schema"] += 1
        if not errs:
            failures.append(f"{rel}: expected a schema error, schema passed")
        elif fx.get("python_error", fx["error"]) and not any(fx.get("python_error", fx["error"]) in m for m in errs):
            failures.append(f"{rel}: no error contains {fx.get('python_error', fx['error'])!r}: {errs[:2]}")
    else:
        counts["invalid-rules"] += 1
        if errs:
            failures.append(f"{rel}: rules-layer fixture should pass the schema, got {errs[0]}")

print(f"python-jsonschema {importlib.metadata.version('jsonschema')}: " + ", ".join(f"{k} {v}" for k, v in counts.items()))
if failures:
    print("\n".join("FAIL " + f for f in failures))
    sys.exit(1)
print("ok")
