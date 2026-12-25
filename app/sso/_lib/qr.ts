import { renderSVG } from "uqr";

/**
 * The QR code as inline SVG, drawn on the server so the secret goes to no other service and into no address.
 * The four-module margin is the quiet zone scanners expect.
 */
export const qrSvg = (uri: string) => renderSVG(uri, { border: 4, ecc: "M" });
