# mac-truetone-meter

A small, zero-dependency Python script that reads the True Tone ambient light sensor next to your MacBook's camera and prints live light and color readings as CSV:

- **lux** (ambient illuminance)
- **CIE `X, Y, Z`** (factory-calibrated through the MacBook's cover glass)
- **CIE 1931 `(x, y)`** chromaticity coordinates
- **`cct_K`** correlated color temperature in Kelvin (McCamy's formula)
- **`raw0..raw3`** the 4 raw photodiode channels (handy for spotting saturation or gain jumps)

It reads the ambient light sensor directly and never touches the camera.

## Requirements

- A MacBook with True Tone (MacBook Pro 2018+ or MacBook Air 2019+) with the lid open
- macOS + Python 3

## Usage

```bash
python3 truetone_meter.py
```

Example output:

```text
lux, X, Y, Z, x, y, cct_K, raw0, raw1, raw2, raw3
21.0, 23.68, 21.23, 6.77, 0.4581, 0.4109, 2724, 58, 44, 15, 117
```

Because it prints plain CSV with a header row, you can log straight to a file:

```bash
python3 truetone_meter.py > readings.csv
```

Or view the live readings and save them at the same time:

```bash
python3 truetone_meter.py | tee readings.csv
```

Press `Ctrl+C` to stop.

## Notes

- The sensor sits in the top bezel right next to the FaceTime camera.
- Because the sensor uses interference filters, keep your light source centered in front of the bezel rather than at a steep angle.
- macOS has no public API for the True Tone sensor, so this calls IOKit's private HID event functions (`IOHIDServiceClientCopyEvent`, `kIOHIDEventTypeAmbientLightSensor = 12`) via Python's `ctypes`.
- It is factory-calibrated for broadband ambient light (daylight, bulbs, white LEDs). On narrowband RGB LEDs, expect a small systematic chromaticity offset compared to a spectrometer — worth sanity-checking against a known D65 display (True Tone & Night Shift off) first.

## Credit

Inspired by [os6/nocamera](https://github.com/os6/nocamera), which documented reading CIE `X, Y, Z` from the MacBook True Tone sensor via IOKit.
