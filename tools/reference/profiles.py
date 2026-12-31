"""Make the built-in year of values over time, src/profiles/germany-2019-values.ts, from three published sources.

They are too large for git, so npm run reference leaves this script out. It expects them in more/profiles:

    2019_data_15min.hdf5            459 MB from https://zenodo.org/records/5642902
    emobpy_timeseries_original.zip   46 MB from https://zenodo.org/records/4514928
    generation-2019.csv, load-2019.csv, installed.csv
                                     4 MB from https://www.smard.de/en/downloadcenter/download-market-data, for the country
                                     Germany: wind and photovoltaics in quarter hours, the grid load in quarter hours, and
                                     the installed generation capacity by year

THIRD-PARTY-NOTICES names the sources and their licences.
"""
import json
import zipfile
from pathlib import Path

import h5py
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
SOURCES = Path(__file__).resolve().parent / "more" / "profiles"
OUT = ROOT / "src" / "profiles" / "germany-2019-values.ts"
CHECKS = ROOT / "tests" / "reference" / "germany-2019.json"

# Every quarter hour that a clock on the wall would show, if nobody ever changed it.
CLOCK = pd.date_range("2019-01-01", "2019-12-31 23:45", freq="15min")

# One character for each value, without those that have a meaning in a string or in a web page.
LEVELS = "".join(chr(code) for code in range(ord("#"), ord("~") + 1) if chr(code) not in "\\<")

# Measured solar plants near the homes: peak power of the panels in kW, from table 2 of the paper.
PANELS_KW = {"SOUTH": 14.5, "EAST": 19.5, "WEST": 19.5}
MIX = "solar"

# The heat pumps take their heat from water in a shared network. Until 10 February 2019 it had 5 instead of 10 to 12 degrees,
# because its own heating had failed. Many heat pumps needed two to four times as much electricity as they do otherwise.
NORMAL_AGAIN = "2019-02-12"
# The paper takes everything above 4 kW for the electric heating rod.
ROD_KW = 4


def by_the_clock(values):
    """Values for every day from 0:00 to 23:45. The hour that is missing in March gets values in between those around it, and
    the one that comes twice in October the mean of both."""
    return values.groupby(level=0).mean().reindex(CLOCK).interpolate()


def from_utc(values):
    """The first hour of the year in Germany belongs to the old year in UTC. The same hour one year later is in the file."""
    values = pd.concat([values.iloc[-4:].shift(-365, freq="D"), values.iloc[:-4]])
    values.index = values.index.tz_localize("UTC").tz_convert("Europe/Berlin").tz_localize(None)
    return by_the_clock(values)


def kwh(values):
    """The energy in kWh of a power in kW, or of a table of them."""
    return values.sum() / 4


def measured():
    """The power in kW of all measured homes, their heat pumps and the solar plants, with the times in UTC."""
    with h5py.File(SOURCES / "2019_data_15min.hdf5") as file:
        def column(path):
            table = file[path]["table"]
            return pd.Series(table["P_TOT"] / 1000, pd.to_datetime(table["index"], unit="s"))
        homes = {name: column(f"NO_PV/{name}/HOUSEHOLD") for name in file["NO_PV"]}
        heat_pumps = {name: column(f"{group}/{name}/HEATPUMP") for group in ["NO_PV", "WITH_PV"] for name in file[group]}
        solar = {side: column(f"MISC/PV1/PV/INVERTER/{side}") for side in PANELS_KW}
    return tuple(pd.DataFrame(each).dropna(axis=1) for each in (homes, heat_pumps, solar))


def normal_homes(homes):
    """Those without a month that has more than three times the energy of a usual one. SFH34 heated with 3 kW all May."""
    months = homes.groupby(homes.index.month).sum()
    return homes.loc[:, months.max() < 3 * months.median()]


def normal_heat_pumps(heat_pumps):
    """Those that hardly use their heating rod, and that did not need much more than usual while the network was too cold."""
    later = heat_pumps[NORMAL_AGAIN:]
    rod_share = later[later > ROD_KW].sum() / later.sum()
    months = heat_pumps.groupby(heat_pumps.index.month).sum()
    return heat_pumps.loc[:, (rod_share < 0.15) & (months.loc[1] < 1.4 * months.loc[12])]


def electric_cars():
    """The mean power in kW of 200 simulated cars that charge at home as soon as they arrive, with 3.7 kW."""
    with zipfile.ZipFile(SOURCES / "emobpy_timeseries_original.zip") as archive:
        with archive.open("emobpy_timeseries_original.csv") as file:
            table = pd.read_csv(file, header=None, skiprows=3, usecols=[0, 1, 5, 7], names=["time", "car", "at", "kw"])
    at_home = table.kw.where(table["at"] == "home", 0)
    mean = at_home.groupby(table.time).mean()
    mean.index = pd.to_datetime(mean.index)
    # The cars drive in 2020. The same day of the week is 364 days later. On the first day of the file, all batteries are half
    # empty and charge at once, so that day does not count.
    times = CLOCK + pd.Timedelta(days=364)
    times = times.where(times >= "2020-01-02", times + pd.Timedelta(days=7))
    return pd.Series(mean.reindex(times).to_numpy(), CLOCK)


def germany():
    """The load of Germany, and what its wind and solar plants fed in, in MW, with the installed capacity of the latter."""
    def table(name):
        rows = pd.read_csv(SOURCES / name, sep=";", thousands=",", encoding="utf-8-sig")
        rows.columns = [column.split(" [")[0] for column in rows.columns]
        rows.index = pd.to_datetime(rows["Start date"], format="mixed")
        return rows.drop(columns=["Start date", "End date"])
    # They come as MWh in each quarter hour.
    power = pd.concat([by_the_clock(4 * table(name)) for name in ["load-2019.csv", "generation-2019.csv"]], axis=1)
    installed = table("installed.csv").reindex(CLOCK.union([pd.Timestamp("2020-01-01")])).interpolate().loc[CLOCK]
    return power, installed


def pack(values):
    """One character for each value, evenly spaced between the lowest and the highest."""
    lowest, highest = values.min(), values.max()
    levels = np.rint((values - lowest) / (highest - lowest) * (len(LEVELS) - 1)).astype(int)
    return {"lowest": float(lowest), "highest": float(highest), "levels": "".join(LEVELS[level] for level in levels)}


def main():
    homes, heat_pumps, solar = measured()
    homes, heat_pumps = normal_homes(homes), normal_heat_pumps(heat_pumps)
    cars = electric_cars()
    power, installed = germany()

    # Loads as a share of their highest quarter hour, and what plants feed in as a share of the installed power.
    in_kw = {"home": from_utc(homes.mean(axis=1)), "heat pump": from_utc(heat_pumps.mean(axis=1)), "electric car": cars}
    profiles = {name: values / values.max() for name, values in in_kw.items()}
    plants = {f"solar {side.lower()}": from_utc(solar[side]) / PANELS_KW[side] for side in PANELS_KW}
    # Many roofs together face all of these ways. The file has no room for this one, because powerlib can work it out.
    profiles[MIX] = sum(plants.values()) / len(plants)
    profiles.update(plants)
    profiles["German load"] = power["grid load"] / power["grid load"].max()
    for name, column in [("solar", "Photovoltaics"), ("onshore wind", "Wind onshore"), ("offshore wind", "Wind offshore")]:
        profiles[f"German {name}"] = power[column] / installed[column]

    for name, values in profiles.items():
        assert len(values) == 35040 and values.notna().all() and values.min() >= 0, name
    packed = {name: pack(values) for name, values in profiles.items() if name != MIX}
    rows = [f"  {json.dumps(name)}: {{\n    lowest: {row['lowest']:.6g}, highest: {row['highest']:.6g},\n"
            f"    levels: {json.dumps(row['levels'])},\n  }}," for name, row in packed.items()]
    OUT.write_text(f"""// Written by tools/reference/profiles.py, which says where the values come from. The licences are in THIRD-PARTY-NOTICES.

/** The levels from the lowest to the highest value, as one character each. */
export const LEVELS = {json.dumps(LEVELS)};

/** A value for every quarter hour of 2019 in Germany, by the clock on the wall. */
export const PACKED = {{
{chr(10).join(rows)}
}};
""")

    # What the test of the unpacked values needs, straight from the sources.
    times = CLOCK[[0, 1, 95, 8551, 8552, 8555, 8556, 17520, 18192, 18240, 23400, 28712, 28715, 28716, 35039]]
    checks = {name: {"mean": float(values.mean()), "highest": float(values.max()), "highestAt": str(values.idxmax())[:16],
                     "months": [round(float(month), 6) for month in values.groupby(values.index.month).mean()],
                     "values": {str(time)[:16]: round(float(values[time]), 6) for time in times}}
              for name, values in profiles.items()}
    CHECKS.write_text(json.dumps(checks, indent=1) + "\n")

    print(f"{homes.shape[1]} homes: {', '.join(homes)}\n{heat_pumps.shape[1]} heat pumps: {', '.join(heat_pumps)}")
    for name, values in in_kw.items():
        print(f"{name}: {kwh(values):.0f} kWh a year, highest {values.max():.2f} kW on {values.idxmax()}, "
              f"{values.max() / values.mean():.1f} times the mean")
    for name, values in profiles.items():
        if name not in in_kw:
            print(f"{name}: {kwh(values):.0f} hours at full power, highest {values.max():.3f} on {values.idxmax()}")
    print("TWh in 2019:", (power.sum() / 4e6).round(1).to_dict())
    print("What the mean of all homes hides, highest quarter hour of 100 random groups, in times their mean:")
    chance = np.random.default_rng(1)
    for table, sizes in [(homes, [1, 3, 5, 10, 20]), (heat_pumps, [1, 3, 5])]:
        for size in sizes:
            groups = [table[chance.choice(table.columns, size, replace=False)].mean(axis=1) for _ in range(100)]
            print(f"  {size:2} of {table.shape[1]}: {np.mean([group.max() / group.mean() for group in groups]):.1f}")


if __name__ == "__main__":
    main()
