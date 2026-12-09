// The product Worker's one Langfuse host (Langfuse Cloud US), here so the egress gate sees every Langfuse URL the Worker
// builds: the trace exporter and the daily trace delete both start from it.
export const LANGFUSE_HOST = 'https://us.cloud.langfuse.com'
