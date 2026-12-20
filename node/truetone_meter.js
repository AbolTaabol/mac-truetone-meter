/*
 * MacBook True Tone Light Sensor (Node.js)
 *
 * Reads the ambient light sensor next to the MacBook's camera and prints
 * lux, CIE X/Y/Z, chromaticity (x, y), correlated color temperature (Kelvin),
 * and the four raw sensor channels as CSV lines.
 *
 * It reads the ambient light sensor directly and never touches the camera.
 * Requires a MacBook with True Tone (Pro 2018+ or Air 2019+), lid open,
 * and Node.js:
 *   - Node 26.9+ (default, USE_BUILTIN_FFI = true): zero dependencies, no `npm install` needed
 *   - Older Node (20/22/24): set USE_BUILTIN_FFI = false and run `npm install` inside `node/` once
 *
 * Usage:
 *   node node/truetone_meter.js
 *   node node/truetone_meter.js > readings.csv
 *   node node/truetone_meter.js | tee readings.csv
 */

// Pause between readings, in milliseconds:
const READ_INTERVAL_MS = 500;

// FFI (Foreign Function Interface) lets Node.js call macOS's C sensor drivers directly.
// Set to true for Node.js 26.9+ (default: built-in node:ffi, no npm install needed),
// or false for older Node.js (uses the koffi package after `npm install` in `node/`):
const USE_BUILTIN_FFI = true;

// Apple's internal event ID for the ambient light sensor (ALS) in macOS IOKit:
const ALS_EVENT_TYPE = 12;


function main() {
  // Find the light sensor. We keep 'client' and 'services' until exit because
  // 'lightSensor' is a reference that lives inside the 'services' list:
  const { client, services, lightSensor } = findLightSensor();
  if (!lightSensor) {
    console.error("Light sensor not found. Make sure the MacBook lid is open (needs True Tone).");
    process.exit(1);
  }

  // Print CSV header row:
  console.log("lux, X, Y, Z, x, y, cct_K, raw0, raw1, raw2, raw3");

  // Take the first reading immediately, then repeat until Ctrl+C:
  printReading(lightSensor);
  const timer = setInterval(() => printReading(lightSensor), READ_INTERVAL_MS);

  // Stop the timer and release macOS sensor handles when the user presses Ctrl+C:
  process.on("SIGINT", () => {
    clearInterval(timer);
    closeLightSensor(client, services);
    process.exit(0);
  });
}


function printReading(lightSensor) {
  // Read one sample from the sensor and print it as a CSV line:
  const reading = readSensor(lightSensor);
  if (!reading) {
    return;
  }

  const { lux, X, Y, Z, raw0, raw1, raw2, raw3 } = reading;

  // Normalize X and Y by (X + Y + Z) to get brightness-independent color
  // coordinates (x, y), then estimate color temperature in Kelvin:
  const total = X + Y + Z;
  let x = 0.0;
  let y = 0.0;
  let cct = 0.0;
  if (total > 0) {
    x = X / total;
    y = Y / total;
    cct = calculateCct(x, y);
  }

  // Print one CSV line:
  console.log(
    `${lux.toFixed(1)}, ${X.toFixed(2)}, ${Y.toFixed(2)}, ${Z.toFixed(2)}, ` +
    `${x.toFixed(4)}, ${y.toFixed(4)}, ${cct.toFixed(0)}, ` +
    `${raw0.toFixed(0)}, ${raw1.toFixed(0)}, ${raw2.toFixed(0)}, ${raw3.toFixed(0)}`
  );
}


// --- Color math ---

function calculateCct(x, y) {
  // Calculate correlated color temperature (Kelvin) using McCamy's formula.
  // Note: CCT is only meaningful for near-white light, not saturated colors.

  // Avoid dividing by zero when y reaches 0.1858 (the lower limit of McCamy's formula):
  if (y <= 0.1858) {
    return 0.0;
  }
  const n = (x - 0.3320) / (0.1858 - y);
  const cct = (449.0 * n ** 3) + (3525.0 * n ** 2) + (6823.3 * n) + 5520.33;

  // Return 0 if the result falls outside a realistic white-light range (1,000-25,000 K):
  if (cct < 1000 || cct > 25000) {
    return 0.0;
  }
  return cct;
}


// --- macOS IOKit sensor plumbing ---

// Paths to the macOS system frameworks needed to talk to HID (Human Interface Device)
// sensors — macOS's system for keyboards, trackpads, and built-in sensors:
const CORE_FOUNDATION_PATH = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
const IOKIT_PATH = "/System/Library/Frameworks/IOKit.framework/IOKit";

// macOS's sensor drivers are written in C, and compiled libraries don't tell Node.js
// what types each function expects or returns. Declaring each C signature lets Node.js
// pass 64-bit macOS object handles (pointers) and decimals (doubles) correctly.
const {
  CFArrayGetCount,
  CFArrayGetValueAtIndex,
  CFRelease,
  IOHIDEventSystemClientCreate,
  IOHIDEventSystemClientCopyServices,
  IOHIDServiceClientCopyEvent,
  IOHIDEventGetFloatValue,
} = loadFrameworks();


function loadFrameworks() {
  if (USE_BUILTIN_FFI) {
    return loadWithBuiltinFfi();
  } else {
    return loadWithKoffi();
  }
}


function loadWithBuiltinFfi() {
  // Load CoreFoundation and IOKit using Node.js 26.9+'s built-in node:ffi (no npm install):
  const { dlopen } = require("node:ffi");

  // CoreFoundation (working with Apple arrays and objects):
  const coreFoundation = dlopen(CORE_FOUNDATION_PATH, {
    // Count how many items are in an Apple array:
    CFArrayGetCount: { arguments: ["pointer"], return: "int64" },
    // Grab one item from an Apple array by index:
    CFArrayGetValueAtIndex: { arguments: ["pointer", "int64"], return: "pointer" },
    // Free a macOS object when we're done with it:
    CFRelease: { arguments: ["pointer"], return: "void" },
  });

  // IOKit (talking to HID sensors):
  const iokit = dlopen(IOKIT_PATH, {
    // Open a connection to macOS's HID sensor system:
    IOHIDEventSystemClientCreate: { arguments: ["pointer"], return: "pointer" },
    // Get an Apple array of every HID device on the Mac:
    IOHIDEventSystemClientCopyServices: { arguments: ["pointer"], return: "pointer" },
    // Ask a device for its latest event (takes: service, event_type, options, flags):
    IOHIDServiceClientCopyEvent: { arguments: ["pointer", "int64", "int32", "int64"], return: "pointer" },
    // Read one decimal value (lux, X, Y, Z, or raw channel) from an event:
    IOHIDEventGetFloatValue: { arguments: ["pointer", "int32"], return: "double" },
  });

  return {
    ...coreFoundation.functions,
    ...iokit.functions,
  };
}


function loadWithKoffi() {
  // Fallback for Node.js < 26.9 using the koffi npm package (same 7 functions as above):
  const koffi = require("koffi");
  const coreFoundation = koffi.load(CORE_FOUNDATION_PATH);
  const iokit = koffi.load(IOKIT_PATH);

  return {
    // CoreFoundation:
    CFArrayGetCount: coreFoundation.func("long CFArrayGetCount(void *theArray)"),
    CFArrayGetValueAtIndex: coreFoundation.func("void *CFArrayGetValueAtIndex(void *theArray, long idx)"),
    CFRelease: coreFoundation.func("void CFRelease(void *cf)"),

    // IOKit:
    IOHIDEventSystemClientCreate: iokit.func("void *IOHIDEventSystemClientCreate(void *allocator)"),
    IOHIDEventSystemClientCopyServices: iokit.func("void *IOHIDEventSystemClientCopyServices(void *client)"),
    IOHIDServiceClientCopyEvent: iokit.func(
      "void *IOHIDServiceClientCopyEvent(void *service, int64_t type, int32_t options, int64_t flags)"
    ),
    IOHIDEventGetFloatValue: iokit.func("double IOHIDEventGetFloatValue(void *event, int32_t field)"),
  };
}


function findLightSensor() {
  // Find the HID device that answers ambient light sensor events.

  // Connect to the macOS HID event system (null uses the default memory allocator):
  const client = IOHIDEventSystemClientCreate(null);
  if (!client) {
    return { client: null, services: null, lightSensor: null };
  }

  // List every HID device on the Mac (keyboard, trackpad, sensors, etc.):
  const services = IOHIDEventSystemClientCopyServices(client);
  if (!services) {
    CFRelease(client);
    return { client: null, services: null, lightSensor: null };
  }

  // Ask each device for an ambient light event (the two 0s are unused options and flags);
  // the first device that replies is our True Tone light sensor:
  const count = CFArrayGetCount(services);
  for (let i = 0; i < count; i++) {
    const service = CFArrayGetValueAtIndex(services, i);
    const event = IOHIDServiceClientCopyEvent(service, ALS_EVENT_TYPE, 0, 0);
    if (event) {
      CFRelease(event);
      // Return client and services too so they stay alive until closeLightSensor() frees them:
      return { client, services, lightSensor: service };
    }
  }

  closeLightSensor(client, services);
  return { client: null, services: null, lightSensor: null };
}


function readSensor(lightSensor) {
  // Ask the sensor for its latest event (the two 0s are unused options and flags):
  const event = IOHIDServiceClientCopyEvent(lightSensor, ALS_EVENT_TYPE, 0, 0);
  if (!event) {
    return null;
  }

  // Read lux (0), 4 raw photodiode channels (1-4), and calibrated CIE X, Y, Z (7-9).
  // (Fields 5-6 are internal sensor metadata and color-space ID.)
  const lux = readField(event, 0);
  const raw0 = readField(event, 1);
  const raw1 = readField(event, 2);
  const raw2 = readField(event, 3);
  const raw3 = readField(event, 4);
  const X = readField(event, 7);
  const Y = readField(event, 8);
  const Z = readField(event, 9);

  // IOHIDServiceClientCopyEvent creates a new event in memory each time, so free it right away:
  CFRelease(event);

  return { lux, X, Y, Z, raw0, raw1, raw2, raw3 };
}


function closeLightSensor(client, services) {
  // Free the macOS HID client and device list when we're done:
  if (services) {
    CFRelease(services);
  }
  if (client) {
    CFRelease(client);
  }
}


function readField(event, fieldIndex) {
  // Read one decimal field from an ambient light sensor event.
  // IOKit combines the event ID (upper 16 bits) and field number (lower 16 bits)
  // into a single ID — e.g., event 12 and field 7 become (12 << 16) | 7:
  const fieldId = (ALS_EVENT_TYPE << 16) | fieldIndex;
  return IOHIDEventGetFloatValue(event, fieldId);
}


// Start the program now that all helpers and macOS frameworks are loaded:
main();
