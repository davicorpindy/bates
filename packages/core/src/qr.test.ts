import { describe, expect, it } from 'vitest';
import { encodeQrMatrix, renderQrSvg, renderQrTerminalText } from './qr.js';

function isFinderAt(matrix: boolean[][], top: number, left: number): boolean {
  for (let r = 0; r < 7; r += 1) {
    for (let c = 0; c < 7; c += 1) {
      const expected =
        r === 0 ||
        r === 6 ||
        c === 0 ||
        c === 6 ||
        (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      if (matrix[top + r]?.[left + c] !== expected) {
        return false;
      }
    }
  }
  return true;
}

describe('@bates/core/qr pure-TS QR matrix encoder', () => {
  it('encodes short and Tailscale-length URLs into valid QR matrices with finder/timing/dark patterns', () => {
    const shortMatrix = encodeQrMatrix('https://bates.dev');
    expect(shortMatrix.length).toBe(25); // Version 2 (17 bytes > 14 max of V1)
    expect(isFinderAt(shortMatrix, 0, 0)).toBe(true);
    expect(isFinderAt(shortMatrix, 0, shortMatrix.length - 7)).toBe(true);
    expect(isFinderAt(shortMatrix, shortMatrix.length - 7, 0)).toBe(true);
    expect(shortMatrix[shortMatrix.length - 8]?.[8]).toBe(true); // dark module

    const tailscaleUrl =
      'http://macbook-pro.tailnet-abc123.ts.net:8767/auth/qr?code=AbCdEfGhIjKlMnOpQrStUvWxYz012345';
    const urlMatrix = encodeQrMatrix(tailscaleUrl);
    expect(urlMatrix.length).toBeGreaterThanOrEqual(37); // >= Version 5
    expect(isFinderAt(urlMatrix, 0, 0)).toBe(true);
    expect(isFinderAt(urlMatrix, 0, urlMatrix.length - 7)).toBe(true);
    expect(isFinderAt(urlMatrix, urlMatrix.length - 7, 0)).toBe(true);
    expect(urlMatrix[urlMatrix.length - 8]?.[8]).toBe(true);

    // Deterministic output
    expect(encodeQrMatrix(tailscaleUrl)).toEqual(urlMatrix);
  });

  it('renders crisp SVG and Unicode terminal QR outputs and rejects payloads > 213 bytes', () => {
    const svg = renderQrSvg('http://100.64.1.5:8767/auth/qr?code=test123');
    expect(svg).toContain('<svg');
    expect(svg).toContain('<rect');
    expect(svg).toContain('<path d="M');
    expect(svg).toContain('shape-rendering="crispEdges"');

    const term = renderQrTerminalText('http://100.64.1.5:8767/auth/qr?code=test123');
    const lines = term.split('\n');
    expect(lines.length).toBeGreaterThan(10);
    expect(term).toMatch(/[█▀▄]/);

    expect(() => encodeQrMatrix('x'.repeat(250))).toThrow(/exceeds maximum supported capacity/);
  });
});
