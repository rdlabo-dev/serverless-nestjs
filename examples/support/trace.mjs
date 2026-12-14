// Render only allowlisted metadata. A review points back to its own attempt.
export function printEvent(event) {
  switch (event.type) {
    case 'turn.started':
      console.log('Run', event.runId);
      break;
    case 'route.selected':
      console.log('#' + event.stepId, 'route', event.difficulty, '→', event.selected);
      break;
    case 'stage.completed':
      console.log(
        '#' + event.stepId,
        event.stage,
        event.model ?? '',
        event.tokens,
        'tokens',
        event.durationMs.toFixed(1) + 'ms',
        event.status,
      );
      break;
    case 'review.completed':
      console.log('  #' + event.stepId, 'reviewed #' + event.targetStepId, '→', event.verdict);
      break;
    case 'tool.completed':
      console.log('#' + event.stepId, 'tool', event.name, event.durationMs.toFixed(1) + 'ms', event.status);
      break;
    case 'turn.completed':
      console.log(event.status, event.totalTokens, 'tokens', event.durationMs.toFixed(1) + 'ms');
      break;
  }
}
