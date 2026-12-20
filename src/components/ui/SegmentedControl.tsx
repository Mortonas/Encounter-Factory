import { useId } from "react";
import { motion } from "motion/react";
import { cn } from "../../lib/utils";

interface SegmentedControlProps {
  "aria-labelledby"?: string;
  "aria-label"?: string;
  options: { label: string; value: any; hint?: string }[];
  value: any;
  onChange: (value: any) => void;
  className?: string;
  density?: "default" | "compact";
}

export function SegmentedControl({
  options,
  value,
  onChange,
  className,
  density = "default",
  "aria-labelledby": labelledBy,
  "aria-label": ariaLabel,
}: SegmentedControlProps) {
  const selectionId = useId();

  return (
    <div role="group" aria-labelledby={labelledBy} aria-label={ariaLabel} className={cn("relative flex min-w-0 p-1 bg-zinc-950/50 border border-white/5 rounded-xl", className)}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "relative py-2 font-bold uppercase transition-colors duration-300",
            density === "compact"
              ? "min-w-0 flex-auto whitespace-nowrap px-1 text-[10px] tracking-normal"
              : "flex-1 px-3 text-xs tracking-widest",
            value === option.value ? "text-white" : "text-zinc-500 hover:text-zinc-300"
          )}
        >
          {value === option.value && (
            <motion.span
              layoutId={`segmented-selection-${selectionId}`}
              className="absolute inset-0 rounded-lg bg-primary shadow-[0_0_15px_rgba(var(--color-primary),0.3)]"
              transition={{ type: "spring", stiffness: 400, damping: 30 }}
            />
          )}
          <span className="relative z-10">
            {option.label}
            {option.hint && <span className="block text-[10px] font-medium normal-case opacity-50">{option.hint}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}
