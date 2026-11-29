declare const qrcode: (typeNumber: number, errorCorrectionLevel: string, ...rest: unknown[]) => {
  addData(data: string, mode?: string): void;
  make(): void;
  createSvgTag(opts?: { cellSize?: number; margin?: number; scalable?: boolean }): string;
};
export default qrcode;
