// The public (hosted) page must never write the scope's calibration EEPROM.
// Plain Node tests have no `import.meta.env`; they count as a local build.
export const scopeWrites = import.meta.env?.VITE_HOSTED !== "1";
