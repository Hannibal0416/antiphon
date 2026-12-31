/** The screen that a page is shown on, in its own pixels. */
export interface PageSize {
  name: string;
  width: number;
  height: number;
}

export const SIZES: PageSize[] = [
  { name: 'Phone', width: 375, height: 667 },
  { name: 'Large phone', width: 425, height: 812 },
  { name: 'Tablet', width: 768, height: 1024 },
  { name: 'Laptop', width: 1440, height: 900 },
];

export const measures = ({ width, height }: PageSize): string => `${width} × ${height}`;

/** As large as there is room for it, and never larger than it is. */
export function fitted(size: { width: number; height: number }, room: { width: number; height: number }): { width: number; height: number } {
  const scale = Math.max(0, Math.min(1, room.width / size.width, room.height / size.height));
  return { width: Math.floor(size.width * scale), height: Math.floor(size.height * scale) };
}
