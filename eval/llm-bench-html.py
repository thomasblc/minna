#!/usr/bin/env python3
"""The Android speed report as one HTML page, from bench rounds (android-llm-bench.sh summaries).

    python3 eval/llm-bench-html.py <out.html> <round dir> [<round dir> ...]

Runs of the same setting (name, name-2, ...) across the given rounds are averaged, and the spread
(min to max) is shown next to the mean, so one noisy run does not decide anything.
"""
import html, json, os, re, statistics, sys

out, dirs = sys.argv[1], sys.argv[2:]
runs = {}
for d in dirs:
    p = os.path.join(d, 'summary.json')
    if not os.path.exists(p):
        continue
    for name, row in json.load(open(p)).items():
        runs.setdefault(re.sub(r'-\d+$', '', name), []).append(row)

LABEL = {
    'base': 'Q4_K_M, 4 threads (today)', 'q40': 'Q4_0', 't4-fa': 'Flash attention', 't4-kvq8': 'KV cache q8 + flash attention',
    't4-mask': 'Big cores pinned', 't4-tb8': '8 threads to read the prompt', 't4-ub512': 'ubatch 512', 't3': '3 threads', 't6': '6 threads',
    'q40-tb8': 'Q4_0 + 8 prompt threads', 'q40-fa': 'Q4_0 + flash attention', 'q40-kvq8': 'Q4_0 + KV q8 + flash attention',
    'q40-kq8': 'Q4_0 + K cache q8 + flash attention', 'q40-mask': 'Q4_0 + big cores pinned',
}

def stat(rows, key, scale=1.0):
    xs = [r[key] * scale for r in rows if isinstance(r.get(key), (int, float))]
    if not xs:
        return None
    return statistics.mean(xs), min(xs), max(xs), len(xs)

def cell(s, digits=1, best=None, lower_is_better=False):
    if not s:
        return '<td class="n">n/a</td>'
    m, lo, hi, n = s
    spread = f'<span class="sp">{lo:.{digits}f} to {hi:.{digits}f}</span>' if n > 1 else ''
    win = ' win' if best is not None and abs(m - best) < 1e-9 else ''
    return f'<td class="n{win}">{m:.{digits}f}{spread}</td>'

cols = [('prime_ms', 'Prompt read at launch, s', 0.001, 1, True), ('prime_pp_tps', 'Prompt read, tok/s', 1, 0, False),
        ('decode_tps', 'Writing, short context, tok/s', 1, 1, False), ('step_gen_tps', 'Writing in a real request, tok/s', 1, 1, False),
        ('turn_ms_mean', 'Mean request, s', 0.001, 1, True)]
order = sorted(runs, key=lambda k: (stat(runs[k], 'turn_ms_mean') or (9e9,))[0])
bests = {}
for key, _, sc, _, low in cols:
    # Only settings measured at least twice can be 'best': one run is inside the noise.
    vals = [stat(runs[k], key, sc)[0] for k in order if stat(runs[k], key, sc) and len(runs[k]) > 1]
    bests[key] = (min(vals) if low else max(vals)) if vals else None
rows_html = []
for k in order:
    r = runs[k]
    tools = '; '.join(','.join(t or []) for t in (r[0].get('turn_tools') or []))
    rows_html.append('<tr><th>' + html.escape(LABEL.get(k, k)) + f'<span class="sp">{len(r)} run{"s" if len(r) > 1 else ""}</span></th>' +
                     ''.join(cell(stat(r, key, sc), dg, bests[key]) for key, _, sc, dg, _ in cols) + '</tr>')
head = '<tr><th>Setting</th>' + ''.join(f'<th class="n">{html.escape(t)}</th>' for _, t, _, _, _ in cols) + '</tr>'
table = f'<table><thead>{head}</thead><tbody>{"".join(rows_html)}</tbody></table>'

body = open(os.path.join(os.path.dirname(__file__), 'llm-bench-notes.html')).read().replace('{{TABLE}}', table)
page = f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Jarvis Android speed</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&display=swap" rel="stylesheet">
<style>
:root{{--bg:#0B0E0D;--card:#131817;--line:#24302C;--text:#ECF1EE;--muted:#93A39C;--acc:#18E3C1}}
*{{box-sizing:border-box}} body{{margin:0;background:var(--bg);color:var(--text);font:400 16px/1.55 Geist,system-ui,sans-serif}}
main{{max-width:1100px;margin:0 auto;padding:48px 24px 64px}}
h1{{font-weight:500;font-size:36px;line-height:1.15;margin:0 0 8px}} h2{{font-weight:500;font-size:24px;line-height:1.2;margin:48px 0 16px}}
h3{{font-weight:500;font-size:16px;margin:24px 0 8px}}
p,li{{max-width:75ch}} .muted,.sp{{color:var(--muted)}} .sp{{display:block;font-size:12px}}
.kpis{{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:16px;margin:32px 0}}
.kpi{{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}}
.kpi b{{display:block;font-weight:500;font-size:30px;color:var(--acc);font-variant-numeric:tabular-nums}}
table{{width:100%;border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums}}
th,td{{text-align:left;padding:8px 12px;border-bottom:1px solid var(--line);vertical-align:top}}
thead th{{color:var(--muted);font-weight:500;font-size:13px}} .n{{text-align:right}} td.win{{color:var(--acc);font-weight:500}}
.wrap{{overflow-x:auto}} code{{font-size:14px;background:var(--card);padding:0 4px;border-radius:4px}}
ol li,ul li{{margin:8px 0}} .tag{{font-size:12px;color:var(--bg);background:var(--acc);border-radius:4px;padding:0 8px;margin-right:8px;font-weight:500}}
.p2{{background:var(--muted)}}
@media (prefers-reduced-motion: reduce){{*{{transition:none!important}}}}
</style></head><body><main>{body}</main></body></html>'''
open(out, 'w').write(page)
print(out)
