/**
 * Getting a report out of the browser.
 *
 * The only impure part of exporting; everything that decides *what* the file
 * contains lives in `domain/reports/export.ts` and is tested there.
 */

/** Save a string as a file. */
export function downloadText(content: string, fileName: string, mime: string): void {
  // A BOM so Excel opens UTF-8 CSV as UTF-8 rather than as the system codepage,
  // which is what turns "Marjane" into mojibake in a French Windows install.
  const BOM = '﻿';
  const body = mime === 'text/csv' ? BOM + content : content;
  const blob = new Blob([body], { type: `${mime};charset=utf-8` });
  triggerDownload(URL.createObjectURL(blob), fileName);
}

function triggerDownload(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking immediately can cancel the download in Safari; one frame is enough.
  requestAnimationFrame(() => URL.revokeObjectURL(url));
}

/**
 * Rasterise a DOM subtree to a PNG.
 *
 * Done by inlining the node into an SVG `<foreignObject>` and painting that to
 * a canvas — no rendering library, nothing added to the bundle. Computed styles
 * are copied onto the clone because a `foreignObject` gets no stylesheet from
 * the host document, and CSS custom properties are resolved to real values for
 * the same reason.
 *
 * Charts drawn as real SVG survive this exactly; the trade is that it cannot
 * capture anything painted by a `<canvas>`, and this app has none.
 */
export async function downloadNodeAsPng(node: HTMLElement, fileName: string): Promise<void> {
  const { width, height } = node.getBoundingClientRect();
  if (width === 0 || height === 0) throw new Error('the report has no size on screen yet');

  const scale = Math.min(window.devicePixelRatio || 1, 2);
  const clone = node.cloneNode(true) as HTMLElement;
  inlineStyles(node, clone);

  const surface = getComputedStyle(document.body).backgroundColor || '#ffffff';
  clone.style.backgroundColor = surface;
  clone.style.padding = '16px';
  clone.style.width = `${width}px`;

  const wrapper = document.createElement('div');
  wrapper.append(clone);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width)}" height="${Math.ceil(height + 32)}">` +
    `<foreignObject width="100%" height="100%">` +
    `<div xmlns="http://www.w3.org/1999/xhtml">${wrapper.innerHTML}</div>` +
    `</foreignObject></svg>`;

  const image = new Image();
  image.decoding = 'sync';
  const source = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('the report could not be rasterised'));
    image.src = source;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil((height + 32) * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('this browser has no 2D canvas');
  context.scale(scale, scale);
  context.fillStyle = surface;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('the image could not be encoded');
  triggerDownload(URL.createObjectURL(blob), fileName);
}

/**
 * Copy computed styles from the live tree onto the clone.
 *
 * Only the properties that affect appearance, and only as literal values — a
 * `var(--bt-accent)` inside a `foreignObject` resolves to nothing, so the
 * export would come out unstyled.
 */
const COPIED_PROPERTIES = [
  'color',
  'background-color',
  'border',
  'border-radius',
  'font',
  'font-variant-numeric',
  'text-align',
  'padding',
  'margin',
  'display',
  'flex-direction',
  'align-items',
  'justify-content',
  'gap',
  'grid-template-columns',
  'width',
  'height',
  'opacity',
  'fill',
  'stroke',
  'stroke-width',
] as const;

function inlineStyles(source: Element, target: Element): void {
  const computed = getComputedStyle(source);
  const style = (target as HTMLElement).style;
  for (const property of COPIED_PROPERTIES) {
    const value = computed.getPropertyValue(property);
    if (value) style.setProperty(property, value);
  }

  const sourceChildren = source.children;
  const targetChildren = target.children;
  for (let i = 0; i < sourceChildren.length && i < targetChildren.length; i++) {
    inlineStyles(sourceChildren[i] as Element, targetChildren[i] as Element);
  }
}
