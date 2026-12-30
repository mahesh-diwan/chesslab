# Grading benchmark

Local harness for comparing ChessLab grading output against labeled fixtures.

```bash
node --check scripts/benchmark-grading.mjs
node scripts/benchmark-grading.mjs path/to/fixtures.json
```

Fixture format: array of objects with `expectedGrade/actualGrade` and/or `expectedAccuracy/actualAccuracy`.

Caveat: no exact Chess.com/CAPS2 parity claim. Use public/self-labeled data you are allowed to store locally; do not commit private data.
