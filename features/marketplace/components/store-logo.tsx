import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { getStoreLogoHue, storeLogoDataUri } from "@/lib/store-logo";
import { Store } from "lucide-react";

interface StoreLogoProps {
  logoIcon?: string;
  logoColor?: string;
  className?: string;
  iconClassName?: string;
  fallback?: ReactNode;
}

/** The store's own logo when it has one (shown as an image, so nothing inside the SVG can run), else the fallback icon. */
export function StoreLogo({
  logoIcon,
  logoColor,
  className,
  iconClassName,
  fallback,
}: StoreLogoProps) {
  const src = storeLogoDataUri(logoIcon);
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden",
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn("flex items-center justify-center", iconClassName)}
        style={src ? { filter: `hue-rotate(${getStoreLogoHue(logoColor)}deg)` } : undefined}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" className="size-full object-contain" />
        ) : fallback || <Store className="size-3.5 text-ink-3" />}
      </span>
    </span>
  );
}
