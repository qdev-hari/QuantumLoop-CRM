// Dropdowns with a "Custom…" choice: pick a listed option or type your own.
import { PROJECT_OPTION_MAX_LENGTH } from "@crm/shared/enums";
import { type Option, offered, optionLabel } from "@crm/shared/records";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";

const CUSTOM = "__custom__";
type ControlProps = { id?: string; "aria-invalid"?: boolean; "aria-describedby"?: string };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Project type: one of the company's own, or a custom type typed by hand. */
export function ProjectTypeSelect({
  value,
  onChange,
  options,
  required,
  ...control
}: ControlProps & {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  required?: boolean;
}) {
  const [custom, setCustom] = useState(() => !!value && !options.some((o) => o.key === value));
  return (
    <div className="grid min-w-0 gap-2">
      <Select
        {...control}
        required={required}
        value={custom ? CUSTOM : value}
        onChange={(e) => {
          const picked = e.target.value;
          setCustom(picked === CUSTOM);
          onChange(picked === CUSTOM ? "" : picked);
        }}
        placeholder="Choose a type"
        options={custom ? offered(options, null) : offered(options, value)}
      >
        <option value={CUSTOM}>Custom…</option>
      </Select>
      {custom && (
        <Input
          aria-label="Custom project type"
          required={required}
          maxLength={PROJECT_OPTION_MAX_LENGTH}
          placeholder="Type the project type"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

/** Project deliverables: add any number from the list, or custom ones typed by hand. */
export function DeliverablesSelect({
  value,
  onChange,
  options,
  ...control
}: ControlProps & { value: string[]; onChange: (value: string[]) => void; options: Option[] }) {
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState("");
  const remaining = options
    .filter((o) => !o.off && !value.some((v) => same(v, o.key)))
    .map((o) => ({ value: o.key, label: o.label }));

  const add = (item: string) => {
    const text = item.trim().replace(/\s+/g, " ");
    if (text && !value.some((v) => same(v, text)))
      onChange([...value, options.find((o) => o.key === text || same(o.label, text))?.key ?? text]);
  };
  const addDraft = () => {
    add(draft);
    setDraft("");
    setCustom(false);
  };

  return (
    <div className="grid min-w-0 gap-2">
      <Select
        {...control}
        value={custom ? CUSTOM : ""}
        onChange={(e) => {
          const picked = e.target.value;
          setCustom(picked === CUSTOM);
          if (picked && picked !== CUSTOM) add(picked);
        }}
        placeholder={value.length ? "Add another deliverable" : "Choose a deliverable"}
        options={remaining}
      >
        <option value={CUSTOM}>Custom…</option>
      </Select>
      {custom && (
        <div className="flex min-w-0 gap-2">
          <Input
            aria-label="Custom deliverable"
            maxLength={PROJECT_OPTION_MAX_LENGTH}
            placeholder="Type the deliverable"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault(); // Enter adds the deliverable, it does not submit the form
              addDraft();
            }}
          />
          <Button type="button" variant="secondary" onClick={addDraft} disabled={!draft.trim()}>
            <Plus /> Add
          </Button>
        </div>
      )}
      {value.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-1.5" aria-label="Chosen deliverables">
          {value.map((d) => (
            <li
              key={d}
              className="inline-flex min-w-0 items-center gap-1 rounded-full border border-control-line bg-panel-tint py-0.5 pl-2.5 pr-1 text-[13px] font-semibold"
            >
              <span className="truncate">{optionLabel(options, d)}</span>
              <button
                type="button"
                aria-label={`Remove ${optionLabel(options, d)}`}
                className="grid size-5 shrink-0 place-items-center rounded-full text-soft hover:bg-panel hover:text-ink"
                onClick={() => onChange(value.filter((v) => v !== d))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
