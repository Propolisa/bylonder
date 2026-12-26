"""ISPC's LLVM IR (LLVM 21, for a 32 bit target without vector registers of its own, --target=generic-i32x8) as clang 18
reads it for wasm32: the target, the notation newer than LLVM 18, and maximum and minimum as SSE's maxps and minps give
them, which ISPC emits on the desktop and WebAssembly has (pmax, pmin); a libm call per lane otherwise.
Usage: ispc-wasm.py IN.ll > OUT.ll"""
import re
import sys

LAYOUT = 'e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-n32:64-S128-ni:1:10:20'
# What LLVM 18 does not know and only helps its optimizer.
NEWER = re.compile(r'initializes\((?:[^()]|\([^()]*\))*\) ?| ?range\([^()]*\)|(?<=icmp) samesign|(?<=trunc)(?: nuw| nsw)+'
                   r'|(?<=getelementptr) nusw(?: nuw)?|(?<=getelementptr) nuw|(?<=getelementptr inbounds) nuw')


def splat(line):
    """`splat (float 0.0)` written out, with the vector type its line names before it."""
    while match := re.search(r'splat \((\w+) ([^()]+)\)', line):
        lanes = re.findall(rf'<(\d+) x {match[1]}>', line[:match.start()])[-1]
        line = line[:match.start()] + '<' + ', '.join([f'{match[1]} {match[2]}'] * int(lanes)) + '>' + line[match.end():]
    return line


def extremum(name, lanes, element):
    """a > b ? a : b (or a < b ? a : b), b where either is NaN."""
    vector = f'<{lanes} x {element}>'
    compared = '%b, %a' if name == 'maxnum' else '%a, %b'
    return f'''
define internal {vector} @sse.{name}.v{lanes}{element}({vector} %a, {vector} %b) alwaysinline {{
  %less = fcmp olt {vector} {compared}
  %result = select <{lanes} x i1> %less, {vector} %a, {vector} %b
  ret {vector} %result
}}
'''


def wasm(text):
    text = re.sub(r'^target datalayout = .*$', f'target datalayout = "{LAYOUT}"', text, flags=re.M)
    text = re.sub(r'^target triple = .*$', 'target triple = "wasm32-unknown-wasi-threads"', text, flags=re.M)
    text = re.sub(r' "target-features"="[^"]*"', '', text)
    # Hidden, as the module's own code is, so a side module's calls to them are its own.
    text = re.sub(r'^define (linkonce_odr )?(?!internal)', lambda m: f'define {m[1] or ""}hidden ', text, flags=re.M)
    text = NEWER.sub('', text.replace('captures(none)', 'nocapture'))
    elements = {'f16': 'half', 'f32': 'float'}
    call = re.compile(r'@llvm\.(maxnum|minnum)\.v(\d+)(f16|f32)\(')
    used = sorted({(m[1], m[2], elements[m[3]]) for m in call.finditer(text)})
    text = re.sub(r'^declare .*@llvm\.(maxnum|minnum)\..*\n', '', text, flags=re.M)
    text = call.sub(lambda m: f'@sse.{m[1]}.v{m[2]}{elements[m[3]]}(', text)
    return ''.join(map(splat, text.splitlines(True))) + ''.join(extremum(*entry) for entry in used)


sys.stdout.write(wasm(open(sys.argv[1]).read()))
