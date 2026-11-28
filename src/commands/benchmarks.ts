import * as vscode from 'vscode';
import { DatabricksApiError } from '../core/api/genieClient';
import type { EvalResult, EvalResultDetails, EvalRun } from '../core/api/types';
import { renderEvalReportMarkdown } from '../core/markdown';
import type { Studio } from '../vscode/studio';
import { openVirtualDocumentIn, resolveTargetSpace } from './helpers';

interface BenchmarkReport {
  run: EvalRun;
  results: EvalResult[];
  details: Record<string, EvalResultDetails | undefined>;
}

export async function runBenchmarks(studio: Studio, arg?: unknown): Promise<void> {
  const client = await studio.auth.client();
  const target = await resolveTargetSpace(client, arg);
  if (!target) {
    return;
  }

  const controller = new AbortController();
  let report: BenchmarkReport | undefined;
  await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `Genie benchmarks (Beta): ${target.title}`,
      cancellable: true,
    },
    async (progress, token) => {
      token.onCancellationRequested(() => controller.abort());
      progress.report({ message: 'Starting the evaluation run…' });
      const created = await client.createEvalRun(target.spaceId);
      if (!created.eval_run_id) {
        throw new Error('Databricks did not return an eval_run_id.');
      }
      const runId = created.eval_run_id;
      const run = await client.pollEvalRun(target.spaceId, runId, {
        timeoutMs: studio.settings.pollTimeoutSeconds * 1000,
        signal: controller.signal,
        onStatus: (status) => progress.report({ message: `Run status: ${status}` }),
      });

      progress.report({ message: 'Loading results…' });
      const results = await client.listAllEvalResults(target.spaceId, runId);
      const details: Record<string, EvalResultDetails | undefined> = {};
      for (let index = 0; index < results.length; index++) {
        const result = results[index];
        progress.report({ message: `Loading result ${index + 1} of ${results.length}…` });
        if (result.status !== 'DONE' && result.status !== 'EVALUATION_FAILED') {
          continue;
        }
        try {
          details[result.result_id] = await client.getEvalResultDetails(target.spaceId, runId, result.result_id);
        } catch (err) {
          if (!(err instanceof DatabricksApiError)) {
            throw err;
          }
          studio.output.warn(
            `Could not load details for result ${result.result_id}: ${err.message}`,
          );
        }
      }
      report = { run, results, details };
    },
  );

  if (!report) {
    return;
  }
  const markdown = renderEvalReportMarkdown({
    spaceTitle: target.title,
    run: report.run,
    results: report.results,
    details: report.details,
  });
  await openVirtualDocumentIn(
    studio,
    'genie-answer',
    `benchmarks-${report.run.eval_run_id ?? 'run'}.md`,
    markdown,
  );
}
