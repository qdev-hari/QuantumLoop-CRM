import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

export type ProjectFilters = { type?: string; client?: string };

const fetchProjects = (f: ProjectFilters) =>
  call(
    api.projects.$get({
      query: { ...(f.type ? { type: f.type } : {}), ...(f.client ? { client: f.client } : {}) },
    }),
  );
const fetchProject = (id: number) => call(api.projects[":id"].$get({ param: { id: String(id) } }));
const fetchFormOptions = () => call(api.projects["form-options"].$get());

export const projectsListQuery = (f: ProjectFilters) =>
  queryOptions({
    queryKey: ["projects", "list", f.type ?? "", f.client ?? ""],
    queryFn: () => fetchProjects(f),
  });

export const projectQuery = (id: number) =>
  queryOptions({ queryKey: ["projects", "detail", id], queryFn: () => fetchProject(id) });

export const projectFormOptionsQuery = queryOptions({
  queryKey: ["projects", "form-options"],
  queryFn: fetchFormOptions,
  staleTime: 60_000,
});

export type ProjectList = Awaited<ReturnType<typeof fetchProjects>>;
export type ProjectListItem = ProjectList["items"][number];
export type ProjectDetail = Awaited<ReturnType<typeof fetchProject>>;
export type ProjectFormOptions = Awaited<ReturnType<typeof fetchFormOptions>>;

export type ProjectInput = {
  name: string;
  projectType: string;
  deliverables: string[];
  status: string;
  priority: string;
  projectManagerId: number | null;
  companyId: number | null;
  leadId?: number | null;
  budget: string;
  startDate: string;
  targetDate: string;
  description: string;
  memberIds: number[];
  custom: Record<string, unknown>;
};

export const createProject = (json: ProjectInput) => call(api.projects.$post({ json }));
export const updateProject = (id: number, json: Omit<ProjectInput, "leadId">) =>
  call(api.projects[":id"].$patch({ param: { id: String(id) }, json }));
export const setProjectStatus = (id: number, status: string) =>
  call(api.projects[":id"].status.$post({ param: { id: String(id) }, json: { status } }));
export const setAttribution = (id: number, json: { companyId: number | null; projectType: string }) =>
  call(api.projects[":id"].attribution.$post({ param: { id: String(id) }, json }));
export const saveMyNotes = (id: number, json: { body: string; revision: number }) =>
  call(api.projects[":id"]["my-notes"].$put({ param: { id: String(id) }, json }));

export const reportUrl = (id: number) => `/api/projects/${id}/report.pdf`;
