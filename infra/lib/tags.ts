import { Tags } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';

/** The demo's tags. Applied once to the App, so every taggable resource in every stack gets them. */
export const DEMO_TAGS = { project: 'latency-demo', 'cost-reminder': 'destroy-after-demo' } as const;

export function tagDemo(scope: IConstruct): void {
  for (const [key, value] of Object.entries(DEMO_TAGS)) Tags.of(scope).add(key, value);
}
