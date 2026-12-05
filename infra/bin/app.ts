import { App } from 'aws-cdk-lib';
import { IvsStack } from '../lib/ivs-stack.js';
import { tagDemo } from '../lib/tags.js';

const app = new App();
// Account comes from your AWS CLI profile. Region: us-east-1 unless LATENCY_DEMO_REGION is set.
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: process.env.LATENCY_DEMO_REGION ?? 'us-east-1',
};

tagDemo(app); // every resource in every stack gets the demo tags

new IvsStack(app, 'latency-demo-ivs', { env }); // path A
// The Elemental stack (paths B and C) is added here: new ElementalStack(app, 'latency-demo-elemental', { env });
