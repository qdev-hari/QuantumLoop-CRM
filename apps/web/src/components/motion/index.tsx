// Shared animation primitives (PLAN 8.4). Every screen uses these, so timing stays consistent.
// Only transform and opacity are animated; Motion's `layout` handles reflow with transforms.
import { AnimatePresence, animate, motion, type Transition, useInView, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";

export const spring: Transition = { type: "spring", stiffness: 520, damping: 40, mass: 0.8 };
export const softSpring: Transition = { type: "spring", stiffness: 340, damping: 32 };
export const quick: Transition = { duration: 0.18, ease: [0.22, 1, 0.36, 1] };

export { AnimatePresence, motion, useReducedMotion };

/** Fade and rise in on mount. */
export function FadeIn({
  children,
  delay = 0,
  className,
  y = 6,
}: {
  children: React.ReactNode;
  delay?: number;
  className?: string;
  y?: number;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: reduce ? 0 : y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ...quick, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Container whose children (StaggerItem) appear one after another. */
export function Stagger({
  children,
  className,
  as = "div",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "div" | "ul" | "ol";
}) {
  const Comp = motion[as];
  return (
    <Comp
      className={className}
      initial="hidden"
      animate="show"
      variants={{ show: { transition: { staggerChildren: 0.03 } } }}
    >
      {children}
    </Comp>
  );
}

export function StaggerItem({
  children,
  className,
  as = "div",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "div" | "li";
}) {
  const reduce = useReducedMotion();
  const Comp = motion[as];
  return (
    <Comp
      className={className}
      variants={{ hidden: { opacity: 0, y: reduce ? 0 : 8 }, show: { opacity: 1, y: 0, transition: quick } }}
    >
      {children}
    </Comp>
  );
}

/**
 * A list item that animates in, out, and to its new position when the list is filtered, sorted
 * or regrouped. Wrap the list in <AnimatePresence initial={false}> (or use AnimatedList).
 */
export function ListItem({
  children,
  className,
  as = "li",
  layoutId,
  ...rest
}: {
  children: React.ReactNode;
  className?: string;
  as?: "li" | "div" | "tr";
  layoutId?: string;
} & Omit<React.HTMLAttributes<HTMLElement>, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd">) {
  const reduce = useReducedMotion();
  const Comp = motion[as] as typeof motion.div;
  return (
    <Comp
      layout={reduce ? false : "position"}
      layoutId={layoutId}
      initial={{ opacity: 0, scale: reduce ? 1 : 0.985 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: reduce ? 1 : 0.985, transition: { duration: 0.12 } }}
      transition={spring}
      className={className}
      {...(rest as object)}
    >
      {children}
    </Comp>
  );
}

export function AnimatedList({
  children,
  className,
  as = "ul",
}: {
  children: React.ReactNode;
  className?: string;
  as?: "ul" | "ol" | "div" | "tbody";
}) {
  const Comp = as;
  return (
    <Comp className={className}>
      <AnimatePresence initial={false} mode="popLayout">
        {children}
      </AnimatePresence>
    </Comp>
  );
}

/** Counts up from zero the first time it scrolls into view (dashboard numbers). */
export function CountUp({
  value,
  format = (n: number) => Math.round(n).toLocaleString("en-IN"),
  className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const [shown, setShown] = useState(reduce ? value : 0);
  useEffect(() => {
    if (!inView && document.visibilityState === "visible") return;
    // Background tabs pause animation frames, so show the real number straight away.
    if (reduce || document.visibilityState !== "visible") {
      setShown(value);
      return;
    }
    const controls = animate(shown, value, { duration: 0.7, ease: [0.22, 1, 0.36, 1], onUpdate: setShown });
    return () => controls.stop();
  }, [inView, value, reduce]);
  return (
    <span ref={ref} className={className}>
      {format(shown)}
    </span>
  );
}

/** Animated presence for a single block that appears/disappears (banners, inline forms). */
export function Reveal({
  show,
  children,
  className,
}: {
  show: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          className={className}
          initial={{ opacity: 0, y: reduce ? 0 : -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduce ? 0 : -4, transition: { duration: 0.12 } }}
          transition={quick}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
