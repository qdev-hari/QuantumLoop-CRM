import { cn } from "@/lib/utils";

/** A company's own logo. Most are drawn for white paper, so dark mode puts one behind it. */
export function CompanyLogo({ src, name, className }: { src: string; name: string; className?: string }) {
  return (
    <img
      src={src}
      alt={name}
      className={cn("h-auto w-auto object-contain dark:rounded-control dark:bg-white dark:p-1", className)}
    />
  );
}
