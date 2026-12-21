# mac-truetone-meter

Small Python and Node.js scripts that read the True Tone ambient light sensor next to your MacBook's camera and print live light and color readings as CSV:

- **lux** (ambient illuminance)
- **CIE `X, Y, Z`** (factory-calibrated through the MacBook's cover glass)
- **CIE 1931 `(x, y)`** chromaticity coordinates
- **`cct_K`** correlated color temperature in Kelvin (McCamy's formula)
- **`raw0..raw3`** the 4 raw photodiode channels (handy for spotting saturation or gain jumps)

Both versions read the ambient light sensor directly and never touch the camera.

## Folder layout

- [`python/truetone_meter.py`](python/truetone_meter.py) — zero-dependency Python 3 version (uses built-in `ctypes`)
- [`node/truetone_meter.js`](node/truetone_meter.js) — zero-dependency Node.js 26.9+ version (uses built-in `node:ffi`, with a [`koffi`](https://koffi.dev/) fallback for older Node)

## Requirements

- A MacBook with True Tone (MacBook Pro 2018+ or MacBook Air 2019+) with the lid open
- macOS
- **Python:** Python 3 (no packages needed)
- **Node.js:** Node.js 26.9+ (no packages needed), or Node.js 20/22/24 with `koffi`

## Usage

### Python

```bash
python3 python/truetone_meter.py
```

### Node.js

```bash
node node/truetone_meter.js
```

On Node 26, Node prints a harmless `ExperimentalWarning` about FFI to `stderr` — it won't end up in `> meter-readings.csv`, and `node --no-warnings node/truetone_meter.js` hides it.

*(On Node 20/22/24, set `USE_BUILTIN_FFI = false` at the top of `node/truetone_meter.js`, then run `cd node && npm install && node truetone_meter.js`.)*

### Example output

```text
lux, X, Y, Z, x, y, cct_K, raw0, raw1, raw2, raw3
21.0, 23.68, 21.23, 6.77, 0.4581, 0.4109, 2724, 58, 44, 15, 117
```

Because both print plain CSV with a header row, you can log straight to a file (`>` overwrites, `>>` appends):

```bash
python3 python/truetone_meter.py > meter-readings.csv
node node/truetone_meter.js >> meter-readings.csv
```

Or view the live readings and save them at the same time:

```bash
python3 python/truetone_meter.py | tee meter-readings.csv
node node/truetone_meter.js | tee meter-readings.csv
```

Press `Ctrl+C` to stop.

## Notes

- The sensor sits in the top bezel right next to the FaceTime camera.
- Because the sensor uses interference filters, keep your light source centered in front of the bezel rather than at a steep angle.
- macOS has no public API for the True Tone sensor, so these scripts call IOKit's private HID event functions (`IOHIDServiceClientCopyEvent`, `kIOHIDEventTypeAmbientLightSensor = 12`) directly.
- It is factory-calibrated for broadband ambient light (daylight, bulbs, white LEDs). On narrowband RGB LEDs, expect a small systematic chromaticity offset compared to a spectrometer — worth sanity-checking against a known D65 display (True Tone & Night Shift off) first.

## Credit

Inspired by [os6/nocamera](https://github.com/os6/nocamera), which documented reading CIE `X, Y, Z` from the MacBook True Tone sensor via IOKit.
