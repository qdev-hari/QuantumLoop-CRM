// Apart from the sending itself: notifications import that, and the job list imports notifications.
import { registerJob } from "../../jobs";
import { queueDailyTasks } from "./daily";
import { deliver, prune } from "./deliver";

registerJob({ name: "email", everyMinutes: 1, run: deliver });
registerJob({ name: "email-daily-tasks", everyMinutes: 5, module: "tasks", run: () => queueDailyTasks() });
registerJob({ name: "email-prune", everyMinutes: 60 * 6, run: prune });
