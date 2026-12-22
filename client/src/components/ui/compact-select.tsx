import { ChevronDown } from "lucide-react";
import { forwardRef, type ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A choice from a list of a few to a few dozen, as a native `<select>` drawn
 * with the system's field recipe.
 *
 * Native on purpose: a phone's own list is what it shows best, and keyboard,
 * screen readers and type-to-find come free. What was missing was the look: the
 * browser's own arrow and chrome. `appearance-none` drops them and one
 * `ChevronDown` in `text-tertiary` stands in, so the field sits beside `Input`
 * and the `RadioGroup` chips as one family (same border, `surface-0` ground,
 * `radius-control`, focus ring).
 *
 * `className` goes on the wrapper (a width, `flex-1`), the rest on the
 * `<select>`. Sizes follow `RadioGroup`: `md` is h-10 on a touch screen and h-8
 * from `sm` up, `sm` is h-9 and h-7.
 */
export interface CompactSelectProps extends Omit<ComponentProps<"select">, "size" | "className"> {
  size?: "sm" | "md";
  className?: string;
}

export const CompactSelect = forwardRef<HTMLSelectElement, CompactSelectProps>(function CompactSelect(
  { size = "md", className, children, ...props },
  ref,
) {
  return (
    <span className={cn("relative inline-flex min-w-0", className)}>
      <select
        ref={ref}
        className={cn(
          "peer w-full min-w-0 appearance-none truncate rounded-[var(--radius-control)] border border-border bg-surface-0 pl-3 pr-9 text-text",
          size === "sm" ? "h-9 text-xs sm:h-7" : "h-10 text-sm sm:h-8",
          "transition-colors duration-[var(--duration-fast)] ease-[var(--ease-standard)] motion-reduce:transition-none",
          "hover:bg-surface-1",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-ring-offset focus-visible:ring-focus-ring",
          "disabled:cursor-not-allowed disabled:opacity-40",
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary peer-disabled:opacity-40"
      />
    </span>
  );
});
