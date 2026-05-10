#!/usr/bin/env ts-node
/**
 * Graph Validation CLI
 * Usage: npm run validate:graph -- --tenant <tenantId>
 */

import { graphEngine } from '../src/core/graph/engine';
import { validationPipeline } from '../src/core/validation/pipeline';

async function main() {
  const tenantId = process.argv.find((a) => a.startsWith('--tenant'))
    ? process.argv[process.argv.indexOf('--tenant') + 1]
    : undefined;

  if (!tenantId) {
    console.error('Usage: npm run validate:graph -- --tenant <tenantId>');
    process.exit(1);
  }

  console.log(`Validating graph for tenant: ${tenantId}`);

  try {
    await graphEngine.connect();
    const snapshot = await graphEngine.getSnapshot(tenantId);
    console.log(`Found ${snapshot.stats.nodeCount} nodes, ${snapshot.stats.edgeCount} edges`);

    const result = await validationPipeline.validate(snapshot.nodes, snapshot.edges);

    console.log('\n=== Validation Results ===');
    console.log(`Valid: ${result.valid}`);
    console.log(`Errors: ${result.errors.length}`);
    console.log(`Warnings: ${result.warnings.length}`);
    console.log(`Duration: ${result.duration_ms}ms`);

    if (result.errors.length > 0) {
      console.log('\n--- Errors ---');
      for (const err of result.errors) {
        console.log(`  [${err.severity}] ${err.code}: ${err.message}`);
      }
    }

    if (result.warnings.length > 0) {
      console.log('\n--- Warnings ---');
      for (const warn of result.warnings) {
        console.log(`  [warn] ${warn.code}: ${warn.message}`);
      }
    }

    process.exit(result.valid ? 0 : 1);
  } catch (err) {
    console.error('Validation failed:', err);
    process.exit(1);
  } finally {
    await graphEngine.disconnect();
  }
}

main();
