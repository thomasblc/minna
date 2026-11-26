#!/usr/bin/env python3
"""Summary of an Android speed bench (android-llm-bench.sh): one row per engine setting.

    python3 eval/llm-bench-report.py eval/results/llm-bench-<time>

Reads <setting>.log (logcat of Jarvis) and writes summary.json and summary.md next to them.
"""
import json, os, re, statistics, sys

def num(d, *keys):
    for k in keys:
        if isinstance(d, dict) and d.get(k) is not None:
            return d[k]
    return None

def parse(path):
    r = {'decode': [], 'turns': [], 'steps': [], 'prime': None, 'config': None, 'memory': None, 'turn_ms': [], 'brain_ms': None, 'app_prime_ms': None, 'kept': False, 'check_ms': []}
    for line in open(path, errors='ignore'):
        m = re.search(r'Jarvis\s*: (.*)$', line)
        if not m:
            continue
        t = m.group(1)
        if t.startswith('BENCH config '): r['config'] = json.loads(t[13:])
        elif t.startswith('FEATURE brain ready in ') and r['brain_ms'] is None: r['brain_ms'] = int(re.match(r'FEATURE brain ready in (\d+)', t).group(1))
        elif re.match(r'PRIME en \d+ ms', t) and r['app_prime_ms'] is None: r['app_prime_ms'] = int(re.match(r'PRIME en (\d+)', t).group(1))
        elif t.startswith('PRIME kept '): r['kept'] = True
        elif t.startswith('MODELCHECK ') and 'botpsy' in t: r['check_ms'].append(int(re.search(r' (\d+) ms', t).group(1)))
        elif t.startswith('BENCH decode '): r['decode'].append(json.loads(t[13:]))
        elif t.startswith('BENCH turn '): r['turns'].append(json.loads(t[11:]))
        elif t.startswith('BENCH memory '): r['memory'] = t[13:]
        elif t.startswith('TRACE prime '):
            mm = re.match(r'TRACE prime \w+ (\d+) ms(?: stats (.*))?', t)
            if mm and r['prime'] is None: r['prime'] = {'ms': int(mm.group(1)), 'stats': json.loads(mm.group(2)) if mm.group(2) else None}
        elif re.match(r'TRACE step \d+: final', t) and ' stats ' in t:
            r['steps'].append(json.loads(t.split(' stats ', 1)[1]))
        elif t.startswith('TURN '):
            mm = re.match(r'TURN (\d+) ms', t)
            if mm: r['turn_ms'].append(int(mm.group(1)))
    return r

def mean(xs):
    xs = [x for x in xs if isinstance(x, (int, float))]
    return round(statistics.mean(xs), 1) if xs else None

def main():
    d = sys.argv[1]
    rows = {}
    for f in sorted(os.listdir(d)):
        if not f.endswith('.log'):
            continue
        r = parse(os.path.join(d, f))
        name = f[:-4]
        ps = (r['prime'] or {}).get('stats') or {}
        rows[name] = {
            'config': r['config'],
            # Launch: the brain loaded (its hash check included), then the prompt read, or kept from disk.
            'brain_ms': r['brain_ms'],
            'check_ms': r['check_ms'][0] if r['check_ms'] else None,
            'prompt_from_disk': r['kept'],
            'launch_ms': (r['brain_ms'] or 0) + (0 if r['kept'] and r['app_prime_ms'] is None else (r['app_prime_ms'] or 0)) if r['brain_ms'] is not None else None,
            'turn_direct': [t.get('direct') for t in r['turns']],
            'prime_ms': (r['prime'] or {}).get('ms'),
            'prime_tokens': num(ps, 'promptTokens'),
            'prime_pp_tps': num(ps, 'promptTokensPerSecond', 'ppTPS'),
            'decode_tps': mean([num(x.get('stats') or {}, 'tokensPerSecond', 'TPS') for x in r['decode']]),
            'decode_ms': mean([x.get('ms') for x in r['decode']]),
            'turn_ms': [t.get('ms') for t in r['turns']],
            'turn_ms_mean': mean([t.get('ms') for t in r['turns']]),
            'turn_tools': [t.get('tools') for t in r['turns']],
            'step_gen_tps': mean([num(s, 'tokensPerSecond', 'TPS') for s in r['steps']]),
            'step_pp_tps': mean([num(s, 'promptTokensPerSecond', 'ppTPS') for s in r['steps']]),
            'step_ttft_ms': mean([num(s, 'timeToFirstToken', 'TTFT') for s in r['steps']]),
            'step_prompt_tokens': mean([num(s, 'promptTokens') for s in r['steps']]),
            'step_cached_tokens': mean([num(s, 'cacheTokens', 'CacheTokens') for s in r['steps']]),
            'step_gen_tokens': mean([num(s, 'generatedTokens') for s in r['steps']]),
            'steps': len(r['steps']),
            'memory': r['memory'],
            'raw_step_stats_example': r['steps'][0] if r['steps'] else None,
        }
    json.dump(rows, open(os.path.join(d, 'summary.json'), 'w'), indent=1)
    cols = ['launch_ms', 'brain_ms', 'check_ms', 'prompt_from_disk', 'prime_ms', 'prime_pp_tps', 'decode_tps', 'step_gen_tps', 'step_pp_tps', 'step_ttft_ms', 'step_gen_tokens', 'turn_ms_mean']
    lines = ['| setting | ' + ' | '.join(cols) + ' | tools per turn |', '|' + '---|' * (len(cols) + 2)]
    for n, x in rows.items():
        lines.append(f"| {n} | " + ' | '.join(str(x[c]) for c in cols) + ' | ' + '; '.join(f"{','.join(t or [])}{' (code)' if d else ''} {ms} ms" for t, d, ms in zip(x['turn_tools'], x['turn_direct'], x['turn_ms'])) + ' |')
    open(os.path.join(d, 'summary.md'), 'w').write('\n'.join(lines) + '\n')
    print('\n'.join(lines))

if __name__ == '__main__':
    main()
