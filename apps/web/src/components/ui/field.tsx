import { ChevronDown } from "lucide-react";
import { forwardRef, useId } from "react";
import { cn } from "@/lib/utils";

// What is typed is as large as the page's own text, and 16px on phones: below that, iPhones zoom the
// whole page in when a field is tapped. The field in use turns to the page's surface inside its ring.
const control =
  "w-full min-w-0 rounded-control border border-control-line bg-field px-3 text-[14px] text-ink placeholder:text-faint transition-[background-color,border-color,box-shadow] duration-150 hover:bg-field-hover focus:border-focus focus:bg-raised focus:outline-none focus:ring-3 focus:ring-focus/25 disabled:cursor-not-allowed disabled:bg-panel-tint disabled:text-soft aria-[invalid=true]:border-danger max-nav:text-[16px]";

export const Input = forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(control, "h-[38px] max-nav:h-11", className)} {...props} />
  ),
);
Input.displayName = "Input";

export const Textarea = forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, rows = 3, ...props }, ref) => (
    <textarea
      ref={ref}
      rows={rows}
      className={cn(control, "min-h-20 resize-y py-2 leading-relaxed", className)}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

type SelectProps = React.SelectHTMLAttributes<HTMLSelectElement> & {
  options?: ReadonlyArray<string | { value: string | number; label: string }>;
  placeholder?: string;
};

/** Native select, styled: best on phones and fully accessible. */
export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, options, placeholder, children, ...props }, ref) => (
    <div className={cn("relative min-w-0", className)}>
      <select ref={ref} className={cn(control, "h-[38px] appearance-none pr-9 max-nav:h-11")} {...props}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options?.map((o) =>
          typeof o === "string" ? (
            <option key={o} value={o}>
              {o}
            </option>
          ) : (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ),
        )}
        {children}
      </select>
      <ChevronDown
        className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-soft"
        aria-hidden
      />
    </div>
  ),
);
Select.displayName = "Select";

export function Label({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-[13px] font-semibold leading-[1.4] text-soft", className)} {...props} />;
}

/** Label + control + hint/error, wired up for screen readers. */
export function Field({
  label,
  hint,
  error,
  required,
  className,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: string | null;
  required?: boolean;
  className?: string;
  children: (props: { id: string; "aria-invalid"?: boolean; "aria-describedby"?: string }) => React.ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className={cn("grid min-w-0 gap-1.5", className)}>
      <Label htmlFor={id}>
        {label}
        {required && (
          <span className="text-danger" aria-hidden>
            {" "}
            *
          </span>
        )}
      </Label>
      {children({ id, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy })}
      {error ? (
        <p id={`${id}-error`} className="text-[12.5px] font-semibold text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-[12.5px] text-faint">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** On or off, drawn as a switch (styles/switch.css). It is still a checkbox, to forms and screen readers. */
export const Checkbox = forwardRef<
  HTMLInputElement,
  Omit<React.InputHTMLAttributes<HTMLInputElement>, "type"> & { label?: React.ReactNode }
>(({ className, label, id, ...props }, ref) => {
  const auto = useId();
  const box = (
    <span className={cn("face-switch", className)}>
      <input ref={ref} id={id ?? auto} type="checkbox" {...props} />
      <span className="face-switch-track" aria-hidden />
    </span>
  );
  if (!label) return box;
  return (
    <label
      htmlFor={id ?? auto}
      className="flex min-h-9 cursor-pointer items-center gap-2.5 text-[14px] text-ink"
    >
      {box}
      <span className="min-w-0">{label}</span>
    </label>
  );
});
Checkbox.displayName = "Checkbox";

/** Responsive form grid: one column on phones, more on wider screens. Tracks use minmax(0,1fr). */
export function FormGrid({
  cols = 2,
  className,
  children,
}: {
  cols?: 1 | 2 | 3 | 4;
  className?: string;
  children: React.ReactNode;
}) {
  const map = {
    1: "grid-cols-[minmax(0,1fr)]",
    2: "grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))]",
    3: "grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))]",
    4: "grid-cols-[minmax(0,1fr)] sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(4,minmax(0,1fr))]",
  } as const;
  return <div className={cn("grid gap-4", map[cols], className)}>{children}</div>;
}
