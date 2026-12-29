/**
 * The public menu and the merchant preview must present the same image.
 * Preserve landscape artwork at its natural ratio (including 3:1 and 16:9).
 * Only unusually tall artwork is center-cropped, to keep the menu accessible.
 */
export function StorefrontCover({
  src,
  alt = '',
  className,
  testId,
}: {
  src: string;
  alt?: string;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      className={className}
      data-testid={testId}
      style={{
        width: '100%',
        minWidth: 0,
        containerType: 'inline-size',
        borderRadius: 14,
        overflow: 'hidden',
      }}
    >
      <img
        src={src}
        alt={alt}
        style={{
          display: 'block',
          width: '100%',
          height: 'auto',
          // Reserve the recommended banner ratio until the image decodes.
          aspectRatio: 'auto 3 / 1',
          // Relative to the banner itself, not the surrounding viewport.
          maxHeight: '56.25cqw',
          objectFit: 'cover',
          objectPosition: 'center',
        }}
      />
    </div>
  );
}
