"""Rebuild data/equity169.json: all-in preflop equity for every pair of the 169 starting-hand classes.

Compiles equity169.c, runs it in two parallel parts (50,000 random runouts per matchup),
and writes a flat 169x169 list of integers (equity x 10,000), row = hero class, column = villain class.
Needs a C compiler (gcc or clang). Takes a minute or two.

Usage: python3 tools/build_equity_table.py [samples_per_matchup]
"""
import json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'data', 'equity169.json')
SAMPLES = sys.argv[1] if len(sys.argv) > 1 else '50000'
PARTS = 2  # the published table used two parts; each part has its own random seed

with tempfile.TemporaryDirectory() as tmp:
    exe = os.path.join(tmp, 'equity169')
    subprocess.run([os.environ.get('CC', 'gcc'), '-O3', '-o', exe, os.path.join(HERE, 'equity169.c')], check=True)
    runs = [subprocess.Popen([exe, SAMPLES, str(p), str(PARTS)], stdout=subprocess.PIPE, text=True) for p in range(PARTS)]
    lines = [line for r in runs for line in r.communicate()[0].splitlines()]

table = [5000] * (169 * 169)  # a class against itself splits the pot on average
for line in lines:
    a, b, eq = line.split()
    a, b = int(a), int(b)
    if a == b:
        continue
    table[a * 169 + b] = round(float(eq) * 10000)
    table[b * 169 + a] = 10000 - table[a * 169 + b]

with open(OUT, 'w') as f:
    json.dump(table, f, separators=(',', ':'))
print(f'wrote {OUT} from {len(lines)} matchups')
