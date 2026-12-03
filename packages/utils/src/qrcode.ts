import QRCode from 'qrcode';

export async function generateQrCodeSvg(
  text: string,
  options?: { width?: number; darkColor?: string; lightColor?: string },
): Promise<string> {
  const safeDark = /^#[0-9a-fA-F]{6}$/.test(options?.darkColor || '')
    ? options!.darkColor!
    : '#171411';
  const safeLight = /^#[0-9a-fA-F]{6}$/.test(options?.lightColor || '')
    ? options!.lightColor!
    : '#ffffff';

  return QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 4,
    width: options?.width ?? 240,
    color: {
      dark: safeDark,
      light: safeLight,
    },
  });
}

export async function generateQrCodeDataUrl(
  text: string,
  options?: { width?: number; darkColor?: string; lightColor?: string },
): Promise<string> {
  const safeDark = /^#[0-9a-fA-F]{6}$/.test(options?.darkColor || '')
    ? options!.darkColor!
    : '#171411';
  const safeLight = /^#[0-9a-fA-F]{6}$/.test(options?.lightColor || '')
    ? options!.lightColor!
    : '#ffffff';

  return QRCode.toDataURL(text, {
    errorCorrectionLevel: 'M',
    margin: 4,
    width: options?.width ?? 320,
    color: {
      dark: safeDark,
      light: safeLight,
    },
  });
}
