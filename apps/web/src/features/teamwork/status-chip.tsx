import { useQuery } from "@tanstack/react-query";
import { Briefcase } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useMe } from "@/lib/auth";
import { StatusBox } from "./board";
import { statusQuery } from "./queries";

/** Top bar: your status for today, and a quick way to set it from any page. */
export function StatusChip() {
  const me = useMe();
  const allowed = me.modules.includes("team_work");
  const { data } = useQuery({ ...statusQuery, enabled: allowed });
  const [open, setOpen] = useState(false);
  if (!allowed) return null;
  const s = data?.status;
  const label = s ? s.note || s.projectName || "Working" : "What are you working on?";
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="max-w-56 max-nav:hidden"
        onClick={() => setOpen(true)}
        title="Set what you are working on"
      >
        <Briefcase aria-hidden />
        <span className="truncate">{label}</span>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="What are you working on?"
          description="Your team sees this on the Team Work board for today. A running task timer shows on its own."
        >
          <StatusBox compact onDone={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
