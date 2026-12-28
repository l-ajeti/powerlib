"""Solve grids in MATPOWER files with MATPOWER's own equations, to test reading them.

    matpower.py          the small grids in tests/files/matpower/
    matpower.py more     the files in tools/reference/more/matpower/, for `npm run bench`

The results go into a JSON file next to each grid: the voltage and angle of each bus, and the active and reactive power
that flows into the from end and the to end of each branch. pandapower comes with MATPOWER's equations in Python (PYPOWER). They
work on the tables of the file as they are, unlike pandapower's own converter, which puts some tap changers on the wrong
side. The file is read here once more, without using anything of powerlib's reader.
"""
import json
import re
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from pandapower.pypower.dSbus_dV import dSbus_dV
from pandapower.pypower.idx_brch import branch_cols
from pandapower.pypower.makeSbus import makeSbus
from pandapower.pypower.makeYbus import makeYbus
from scipy.sparse import bmat
from scipy.sparse.linalg import spsolve

HERE = Path(__file__).resolve().parent
SMALL = HERE.parents[1] / "tests" / "files" / "matpower"
MORE = HERE / "more" / "matpower"

PQ, PV, REF, ISOLATED = 1, 2, 3, 4


def number(word):
    if match := re.fullmatch(r"(-?[\d.]+)/sqrt\(3\)", word):
        return float(match[1]) / np.sqrt(3)
    if match := re.fullmatch(r"(-?[\d.]+)/([\d.]+)", word):
        return float(match[1]) / float(match[2])
    return float(word)


def to_per_unit(case):
    """The impedances are in ohm."""
    case["branch"][:, 2:4] /= case["bus"][0, 9] ** 2 / case["baseMVA"]


def from_kw(case):
    case["bus"][:, 2:4] /= 1e3


def reactive_from_power_factor(case):
    case["bus"][:, 3] = case["bus"][:, 2] * np.sin(np.arccos(0.85))


def active_from_power_factor(case):
    case["bus"][:, 2] *= 0.85


def add_a_workshop(case):
    case["bus"][2, 2] = 1.5 * case["bus"][2, 2] + 0.1


def hold_more(case):
    case["gen"][0, 5] = 1.02


def open_the_ring(case):
    case["branch"][2, 10] = 0


def nothing(case):
    pass


# What the code in the files does, translated by hand. Without spaces, commas and the names of the columns.
CODE = {
    "mpc.branch(:[BR_RBR_X])=mpc.branch(:[BR_RBR_X])/(Vbase^2/Sbase)": to_per_unit,
    "mpc.bus(:[PDQD])=mpc.bus(:[PDQD])/1e3": from_kw,
    "mpc.bus(:3:4)=mpc.bus(:3:4)/1000": from_kw,
    "mpc.bus(:QD)=mpc.bus(:PD)*sin(acos(pf))": reactive_from_power_factor,
    "mpc.bus(:PD)=mpc.bus(:PD)*pf": active_from_power_factor,
    "mpc.bus(3PD)=1.5*mpc.bus(3PD)+0.1": add_a_workshop,
    "mpc.gen(1VG)=1.02": hold_more,
    "mpc.branch(3BR_STATUS)=0": open_the_ring,
    "mpc.branch(:[BR_RBR_X])=-2*-mpc.branch(:[BR_RBR_X])/2": nothing,
    "Vbase=mpc.bus(1BASE_KV)*1e3": nothing,
    "Sbase=mpc.baseMVA*1e6": nothing,
    "pf=0.85": nothing,
    "fixed=0": nothing,
}


def read(path):
    text = re.sub(r"^%\{$.*?^%\}$", "", path.read_text(encoding="latin-1"), flags=re.S | re.M)
    text = re.sub(r"%.*", "", text)
    text = re.sub(r"\.\.\.[^\n]*\n", " ", text)
    struct = re.search(r"^\s*(\w+\.)?bus\s*=", text, re.M)[1] or ""
    case = {"baseMVA": number(re.search(rf"^\s*{struct}baseMVA\s*=\s*([^;\s]+)", text, re.M)[1])}
    for table in ["bus", "gen", "branch"]:
        content = re.search(rf"^\s*{struct}{table}\s*=\s*\[(.*?)\]", text, re.M | re.S)[1]
        rows = [re.split(r"[\s,]+", row.strip()) for row in re.split(r"[;\n]", content) if row.strip()]
        case[table] = np.array([[number(word) for word in row[:13]] for row in rows])
    rest = re.sub(r"=\s*(\[.*?\]|\{.*?\})\s*;", "", text, flags=re.S)
    rest = re.sub(r"^if fixed.*?^end", "", rest, flags=re.S | re.M)  # fixed is 0
    for line in re.split(r"[;\n]", rest):
        line = re.sub(r"[\s,]", "", line)
        if "=" in line and not re.match(r"function|(\w+\.)?(version|baseMVA)=|\[.*\]=idx_", line):
            CODE[line](case)
    return case


def solve(case):
    """MATPOWER's runpf: returns the voltages of all buses that are not isolated, and the flows into both ends."""
    bus, gen, branch = case["bus"], case["gen"], case["branch"]
    bus = np.hstack([bus[:, :13], np.zeros((len(bus), 8))])
    bus = bus[bus[:, 1] != ISOLATED]
    place = {n: i for i, n in enumerate(bus[:, 0])}
    gen = gen[(gen[:, 7] > 0) & np.isin(gen[:, 0], bus[:, 0])].copy()
    is_on = (branch[:, 10] > 0) & np.isin(branch[:, 0], bus[:, 0]) & np.isin(branch[:, 1], bus[:, 0])
    on = np.hstack([branch[is_on][:, :11], np.zeros((is_on.sum(), branch_cols - 11))])
    for table, column in [(gen, 0), (on, 0), (on, 1)]:
        table[:, column] = [place[n] for n in table[:, column]]

    base = case["baseMVA"]
    ybus, yf, yt = makeYbus(base, bus, on)
    sbus = makeSbus(base, bus, gen)
    at = gen[:, 0].astype(int)
    has_gen = np.isin(np.arange(len(bus)), at)
    ref = np.flatnonzero((bus[:, 1] == REF) & has_gen)
    pv = np.flatnonzero((bus[:, 1] == PV) & has_gen)
    pq = np.flatnonzero(~has_gen | (bus[:, 1] == PQ))
    if len(ref) == 0:
        ref, pv = pv[:1], pv[1:]
    v = bus[:, 7] * np.exp(1j * np.radians(bus[:, 8]))
    for i, row in zip(at, gen):
        if bus[i, 1] != PQ:
            v[i] *= row[5] / abs(v[i])

    pvpq = np.concatenate([pv, pq])
    for _ in range(50):
        mis = v * np.conj(ybus @ v) - sbus
        f = np.concatenate([mis[pvpq].real, mis[pq].imag])
        if abs(f).max() < 1e-11:
            break
        dvm, dva = dSbus_dV(ybus, v)
        jacobian = bmat([[dva[pvpq][:, pvpq].real, dvm[pvpq][:, pq].real], [dva[pq][:, pvpq].imag, dvm[pq][:, pq].imag]])
        dx = -spsolve(jacobian.tocsc(), f)
        angle, size = np.angle(v), abs(v)
        angle[pvpq] += dx[: len(pvpq)]
        size[pq] += dx[len(pvpq):]
        v = size * np.exp(1j * angle)
    if abs(f).max() * base > 1e-4:
        return None

    flows = np.full((len(branch), 4), np.nan)
    f, t = on[:, 0].astype(int), on[:, 1].astype(int)
    s_from, s_to = v[f] * np.conj(yf @ v) * base, v[t] * np.conj(yt @ v) * base
    flows[is_on] = np.column_stack([s_from.real, s_from.imag, s_to.real, s_to.imag])
    return bus, v, flows


def names_of(case):
    """What powerlib calls the branches. Those with a ratio, a shift or two voltages are transformers, the others lines."""
    kv = {row[0]: row[9] for row in case["bus"]}
    count = Counter()
    for f, t, *_, ratio, shift, _status in case["branch"][:, :11]:
        kind = "line" if ratio in (0, 1) and shift == 0 and kv[f] == kv[t] else "transformer"
        name = f"{kind} {int(f)}-{int(t)}"
        count[name] += 1
        yield name if count[name] == 1 else f"{name} ({count[name]})"


def listed(values):
    return [None if np.isnan(value) else float(f"{value:.12g}") for value in values]


if __name__ == "__main__":
    folder = MORE if sys.argv[1:] == ["more"] else SMALL
    for path in sorted(folder.glob("*.m")):
        case = read(path)
        solution = solve(case)
        if solution is None:
            print(f"{path.stem}: no solution")
            continue
        bus, v, flows = solution
        angle = np.degrees(np.angle(v))
        turn = (angle - bus[:, 8] + 180) % 360 - 180
        results = {
            "buses": {str(int(n)): listed([abs(u), a]) for n, u, a in zip(bus[:, 0], v, angle)},
            "branches": {name: listed(row) for name, row in zip(names_of(case), flows)},
        }
        if folder == MORE:
            # Some files hold the solution. The others hold 1 pu everywhere, or the state of another calculation.
            results["fromVoltagesInFile"] = listed([abs(abs(v) - bus[:, 7]).max(), abs(turn).max()])
        path.with_suffix(".json").write_text(json.dumps(results).replace("], ", "],\n") + "\n")
