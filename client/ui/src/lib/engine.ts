// Which web engine draws the app, as a class on <html> for app.css. The Linux app is WebKitGTK (no "Chrome" in its
// user agent); Windows is WebView2 (Chromium), and so is a Chromium browser showing the UI in development.

/** The Linux app's engine: WebKit on Linux, not Chromium (whose user agent also says AppleWebKit). */
export const isWebKitGtk = (ua: string): boolean => ua.includes('Linux') && ua.includes('AppleWebKit') && !/Chrom(e|ium)\//.test(ua)

/** `.webkitgtk` on the root on WebKitGTK only (#103: its entrances fade without the scale). */
export function markEngine(root: HTMLElement = document.documentElement, ua: string = navigator.userAgent): void {
  root.classList.toggle('webkitgtk', isWebKitGtk(ua))
}

/** This page's engine is WebKitGTK (the Linux app). There every frame of an endless animation re-composites the whole
 *  window on the CPU (about 10 ms a frame at 2560x1600, more at a higher refresh rate), so what would loop forever
 *  plays briefly or shows still (#805, #806). */
export const onWebKitGtk = (): boolean => typeof navigator !== 'undefined' && isWebKitGtk(navigator.userAgent)
