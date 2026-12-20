"""
MacBook True Tone Light Sensor

Reads the ambient light sensor next to the MacBook's camera and prints
lux, CIE X/Y/Z, chromaticity (x, y), correlated color temperature (Kelvin),
and the four raw sensor channels as CSV lines.

It reads the ambient light sensor directly and never touches the camera.
Requires a MacBook with True Tone (Pro 2018+ or Air 2019+), lid open,
and Python 3.

Usage:
  python3 python/truetone_meter.py
  python3 python/truetone_meter.py > readings.csv
  python3 python/truetone_meter.py | tee readings.csv
"""

import ctypes
import sys
import time

# Pause between readings, in seconds:
READ_INTERVAL = 0.5

# Apple's internal event ID for the ambient light sensor (ALS) in macOS IOKit:
ALS_EVENT_TYPE = 12


def main():
    # Find the light sensor. We keep 'client' and 'services' until exit because
    # 'light_sensor' is a reference that lives inside the 'services' list:
    client, services, light_sensor = find_light_sensor()
    if not light_sensor:
        print("Light sensor not found. Make sure the MacBook lid is open (needs True Tone).", file=sys.stderr)
        sys.exit(1)

    # Print CSV header row:
    print("lux, X, Y, Z, x, y, cct_K, raw0, raw1, raw2, raw3", flush=True)

    # Read and print values until the user presses Ctrl+C:
    try:
        while True:
            print_reading(light_sensor)
            time.sleep(READ_INTERVAL)
    except KeyboardInterrupt:
        pass
    finally:
        # Release the macOS sensor handles when the program exits:
        close_light_sensor(client, services)


def print_reading(light_sensor):
    """Read one sample from the sensor and print it as a CSV line."""
    reading = read_sensor(light_sensor)
    if not reading:
        return

    lux, X, Y, Z, raw0, raw1, raw2, raw3 = reading

    # Normalize X and Y by (X + Y + Z) to get brightness-independent color
    # coordinates (x, y), then estimate color temperature in Kelvin:
    total = X + Y + Z
    if total > 0:
        x = X / total
        y = Y / total
        cct = calculate_cct(x, y)
    else:
        x = 0.0
        y = 0.0
        cct = 0.0

    # Print one CSV line:
    print(
        f"{lux:.1f}, {X:.2f}, {Y:.2f}, {Z:.2f}, "
        f"{x:.4f}, {y:.4f}, {cct:.0f}, "
        f"{raw0:.0f}, {raw1:.0f}, {raw2:.0f}, {raw3:.0f}",
        flush=True,
    )


# --- Color math ---

def calculate_cct(x, y):
    """Calculate correlated color temperature (Kelvin) using McCamy's formula.
    Note: CCT is only meaningful for near-white light, not saturated colors.
    """
    # Avoid dividing by zero when y reaches 0.1858 (the lower limit of McCamy's formula):
    if y <= 0.1858:
        return 0.0
    n = (x - 0.3320) / (0.1858 - y)
    cct = (449.0 * n**3) + (3525.0 * n**2) + (6823.3 * n) + 5520.33

    # Return 0 if the result falls outside a realistic white-light range (1,000-25,000 K):
    if cct < 1000 or cct > 25000:
        return 0.0
    return cct


# --- macOS IOKit sensor plumbing ---

# Load the macOS system frameworks needed to talk to HID (Human Interface Device)
# sensors — macOS's system for keyboards, trackpads, and built-in sensors:
iokit = ctypes.CDLL("/System/Library/Frameworks/IOKit.framework/IOKit")
core_foundation = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

# macOS's sensor drivers are written in C, and compiled libraries don't tell Python
# what types each function expects or returns. Without declaring argtypes and restype
# here, ctypes assumes 32-bit ints, which breaks 64-bit macOS object handles (c_void_p)
# and decimal values (c_double). None means the function returns nothing.

# CoreFoundation (working with Apple arrays and objects):

# Count how many items are in an Apple array:
core_foundation.CFArrayGetCount.argtypes = [ctypes.c_void_p]
core_foundation.CFArrayGetCount.restype = ctypes.c_long

# Grab one item from an Apple array by index:
core_foundation.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
core_foundation.CFArrayGetValueAtIndex.restype = ctypes.c_void_p

# Free a macOS object when we're done with it:
core_foundation.CFRelease.argtypes = [ctypes.c_void_p]
core_foundation.CFRelease.restype = None

# IOKit (talking to HID sensors):

# Open a connection to macOS's HID sensor system:
iokit.IOHIDEventSystemClientCreate.argtypes = [ctypes.c_void_p]
iokit.IOHIDEventSystemClientCreate.restype = ctypes.c_void_p

# Get an Apple array of every HID device on the Mac:
iokit.IOHIDEventSystemClientCopyServices.argtypes = [ctypes.c_void_p]
iokit.IOHIDEventSystemClientCopyServices.restype = ctypes.c_void_p

# Ask a device for its latest event (takes: service, event_type, options, flags):
iokit.IOHIDServiceClientCopyEvent.argtypes = [ctypes.c_void_p, ctypes.c_int64, ctypes.c_int32, ctypes.c_int64]
iokit.IOHIDServiceClientCopyEvent.restype = ctypes.c_void_p

# Read one decimal value (lux, X, Y, Z, or raw channel) from an event:
iokit.IOHIDEventGetFloatValue.argtypes = [ctypes.c_void_p, ctypes.c_int32]
iokit.IOHIDEventGetFloatValue.restype = ctypes.c_double


def find_light_sensor():
    """Find the HID device that answers ambient light sensor events."""
    # Connect to the macOS HID event system (None uses the default memory allocator):
    client = iokit.IOHIDEventSystemClientCreate(None)
    if not client:
        return None, None, None

    # List every HID device on the Mac (keyboard, trackpad, sensors, etc.):
    services = iokit.IOHIDEventSystemClientCopyServices(client)
    if not services:
        core_foundation.CFRelease(client)
        return None, None, None

    # Ask each device for an ambient light event (the two 0s are unused options and flags);
    # the first device that replies is our True Tone light sensor:
    count = core_foundation.CFArrayGetCount(services)
    for i in range(count):
        service = core_foundation.CFArrayGetValueAtIndex(services, i)
        event = iokit.IOHIDServiceClientCopyEvent(service, ALS_EVENT_TYPE, 0, 0)
        if event:
            core_foundation.CFRelease(event)
            # Return client and services too so they stay alive until close_light_sensor() frees them:
            return client, services, service

    close_light_sensor(client, services)
    return None, None, None


def read_sensor(light_sensor):
    """Grab the latest light event and return (lux, X, Y, Z, raw0, raw1, raw2, raw3)."""
    # Ask the sensor for its latest event (the two 0s are unused options and flags):
    event = iokit.IOHIDServiceClientCopyEvent(light_sensor, ALS_EVENT_TYPE, 0, 0)
    if not event:
        return None

    # Read lux (0), 4 raw photodiode channels (1-4), and calibrated CIE X, Y, Z (7-9).
    # (Fields 5-6 are internal sensor metadata and color-space ID.)
    lux = read_field(event, 0)
    raw0 = read_field(event, 1)
    raw1 = read_field(event, 2)
    raw2 = read_field(event, 3)
    raw3 = read_field(event, 4)
    X = read_field(event, 7)
    Y = read_field(event, 8)
    Z = read_field(event, 9)

    # IOHIDServiceClientCopyEvent creates a new event in memory each time, so free it right away:
    core_foundation.CFRelease(event)

    return lux, X, Y, Z, raw0, raw1, raw2, raw3


def close_light_sensor(client, services):
    """Free the macOS HID client and device list when we're done."""
    if services:
        core_foundation.CFRelease(services)
    if client:
        core_foundation.CFRelease(client)


def read_field(event, field_index):
    """Read one decimal field from an ambient light sensor event."""
    # IOKit combines the event ID (upper 16 bits) and field number (lower 16 bits)
    # into a single ID — e.g., event 12 and field 7 become (12 << 16) | 7:
    field_id = (ALS_EVENT_TYPE << 16) | field_index
    return iokit.IOHIDEventGetFloatValue(event, field_id)


# Start the program when this file is run directly:
if __name__ == "__main__":
    main()
