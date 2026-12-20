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
 *   - Older Node (20/22/24): set USE_BUILTIN_FFI = false and run `npm install` once
 *
 * Usage:
 *   node node/truetone_meter.js
 *   node node/truetone_meter.js > readings.csv
 *   node node/truetone_meter.js | tee readings.csv
 */

// Pause between readings, in milliseconds:
const READ_INTERVAL_MS = 500;

// Set to true for Node.js 26.9+ (default: built-in node:ffi, no npm install needed),
// or false for older Node.js (uses the koffi package after `npm install`):
const USE_BUILTIN_FFI = true;

// Private IOKit event type for the ambient light sensor (ALS):
const ALS_EVENT_TYPE = 12;


function main() {
  // Initialize the light sensor (keep client & services referenced so macOS doesn't free them):
  const { client, services, lightSensor } = findLightSensor();
  if (!lightSensor) {
    console.log("Light sensor not found. Make sure the MacBook lid is open (needs True Tone).");
    process.exit(1);
  }

  // Print CSV header row:
  console.log("lux, X, Y, Z, x, y, cct_K, raw0, raw1, raw2, raw3");

  // Take the first reading immediately, then repeat until Ctrl+C:
  printReading(lightSensor);
  const timer = setInterval(() => printReading(lightSensor), READ_INTERVAL_MS);

  // Clean up on Ctrl+C (and keep client & services alive until exit):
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

  // Calculate CIE 1931 chromaticity coordinates (x, y) and color temperature (Kelvin):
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

  // Guard against dividing by zero or going below McCamy's epicenter (0.3320, 0.1858):
  if (y <= 0.1858) {
    return 0.0;
  }
  const n = (x - 0.3320) / (0.1858 - y);
  const cct = (449.0 * n ** 3) + (3525.0 * n ** 2) + (6823.3 * n) + 5520.33;
  if (cct < 1000 || cct > 25000) {
    return 0.0;
  }
  return cct;
}


// --- macOS IOKit sensor plumbing ---

// Paths to the macOS system frameworks needed to talk to HID sensors:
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


function loadWithKoffi() {
  // Load CoreFoundation and IOKit using the koffi npm package (Node 20/22/24/26):
  const koffi = require("koffi");
  const coreFoundation = koffi.load(CORE_FOUNDATION_PATH);
  const iokit = koffi.load(IOKIT_PATH);

  return {
    // CoreFoundation (working with Apple arrays and objects):
    CFArrayGetCount: coreFoundation.func("long CFArrayGetCount(void *theArray)"),
    CFArrayGetValueAtIndex: coreFoundation.func("void *CFArrayGetValueAtIndex(void *theArray, long idx)"),
    CFRelease: coreFoundation.func("void CFRelease(void *cf)"),

    // IOKit (talking to HID sensors):
    IOHIDEventSystemClientCreate: iokit.func("void *IOHIDEventSystemClientCreate(void *allocator)"),
    IOHIDEventSystemClientCopyServices: iokit.func("void *IOHIDEventSystemClientCopyServices(void *client)"),
    IOHIDServiceClientCopyEvent: iokit.func(
      "void *IOHIDServiceClientCopyEvent(void *service, int64_t type, int32_t options, int64_t flags)"
    ),
    IOHIDEventGetFloatValue: iokit.func("double IOHIDEventGetFloatValue(void *event, int32_t field)"),
  };
}


function loadWithBuiltinFfi() {
  // Load CoreFoundation and IOKit using Node.js 26.9+'s built-in node:ffi (no npm install):
  const { dlopen } = require("node:ffi");

  const coreFoundation = dlopen(CORE_FOUNDATION_PATH, {
    // CoreFoundation (working with Apple arrays and objects):
    CFArrayGetCount: { arguments: ["pointer"], return: "int64" },
    CFArrayGetValueAtIndex: { arguments: ["pointer", "int64"], return: "pointer" },
    CFRelease: { arguments: ["pointer"], return: "void" },
  });

  const iokit = dlopen(IOKIT_PATH, {
    // IOKit (talking to HID sensors):
    IOHIDEventSystemClientCreate: { arguments: ["pointer"], return: "pointer" },
    IOHIDEventSystemClientCopyServices: { arguments: ["pointer"], return: "pointer" },
    IOHIDServiceClientCopyEvent: { arguments: ["pointer", "int64", "int32", "int64"], return: "pointer" },
    IOHIDEventGetFloatValue: { arguments: ["pointer", "int32"], return: "double" },
  });

  return {
    ...coreFoundation.functions,
    ...iokit.functions,
  };
}


function findLightSensor() {
  // Find the HID service that answers ambient light sensor events.

  // Connect to the macOS HID event system:
  const client = IOHIDEventSystemClientCreate(null);
  if (!client) {
    return { client: null, services: null, lightSensor: null };
  }

  // List every HID service on the Mac (keyboard, trackpad, sensors, etc.):
  const services = IOHIDEventSystemClientCopyServices(client);
  if (!services) {
    CFRelease(client);
    return { client: null, services: null, lightSensor: null };
  }

  // Ask each service for an ambient light event; the first one that replies is our sensor:
  const count = CFArrayGetCount(services);
  for (let i = 0; i < count; i++) {
    const service = CFArrayGetValueAtIndex(services, i);
    const event = IOHIDServiceClientCopyEvent(service, ALS_EVENT_TYPE, 0, 0);
    if (event) {
      CFRelease(event);
      // Return client and services too so macOS keeps them alive while we read the sensor:
      return { client, services, lightSensor: service };
    }
  }

  closeLightSensor(client, services);
  return { client: null, services: null, lightSensor: null };
}


function readSensor(lightSensor) {
  // Grab the latest ambient light event (args: sensor, event type, options, flags):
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

  // CopyEvent allocates a new object each time, so free it to avoid leaking memory:
  CFRelease(event);

  return { lux, X, Y, Z, raw0, raw1, raw2, raw3 };
}


function closeLightSensor(client, services) {
  // Free the macOS HID client and service list when we're done:
  if (services) {
    CFRelease(services);
  }
  if (client) {
    CFRelease(client);
  }
}


function readField(event, fieldIndex) {
  // Read one float field from an ambient light sensor event.
  // IOKit packs the event type in the upper 16 bits and the field number in the lower 16 bits:
  const fieldId = (ALS_EVENT_TYPE << 16) | fieldIndex;
  return IOHIDEventGetFloatValue(event, fieldId);
}


main();
