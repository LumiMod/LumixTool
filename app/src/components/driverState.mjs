export function driverState(driver) {
  if (!driver) return { title: 'desktop.driver.checking', type: 'info' };
  if (!driver.supported) return { title: 'desktop.driver.windows', type: 'info' };
  if (driver.error) return { title: 'desktop.driver.error', type: 'warning' };
  if (driver.ok) return { title: 'desktop.driver.ok', description: driver.driverRequired === false ? 'desktop.driver.macReady' : 'desktop.driver.bound', type: 'success' };
  if (driver.normalPresent && !driver.present) return { title: 'desktop.driver.normal', type: 'warning' };
  if (!driver.present) return { title: 'desktop.driver.absent', description: 'desktop.connect.restartGuide', type: 'info' };
  if (driver.driverDetectable === false) return { title: 'desktop.driver.unknownBinding', description: 'desktop.driver.checkGuid', type: 'warning' };
  if (driver.winusb && driver.guidRegistered === null) return { title: 'desktop.driver.unknownGuid', description: 'desktop.driver.checkGuid', type: 'warning' };
  if (driver.winusb && driver.guidRegistered === false) return { title: 'desktop.driver.missingGuid', description: 'desktop.driver.register', type: 'warning' };
  if (driver.winusb) return { title: 'desktop.driver.problem', description: 'desktop.driver.problemCode', type: 'warning' };
  return { title: 'desktop.driver.missing', type: 'warning' };
}

export const needsDriverSetup = driver => !!driver?.supported && driver.driverRequired !== false && driver.present === true && !driver.ok && !driver.error && driver.driverDetectable !== false && (!driver.winusb || driver.guidRegistered === false);
