// O que este telemóvel suporta em WebXR. Não precisa do A-Frame.
export async function xrSupported() {
  try { return !!(navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar'))); } catch { return false; }
}
