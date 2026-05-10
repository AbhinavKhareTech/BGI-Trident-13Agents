#!/usr/bin/env ts-node
/**
 * Schema Migration CLI
 * Usage: npm run migrate -- --version <target>
 */

import { graphEngine } from '../src/core/graph/engine';
import { schemaRegistry } from '../src/core/schema/registry';

async function main() {
  const targetArg = process.argv.indexOf('--version');
  const target = targetArg !== -1 ? parseInt(process.argv[targetArg + 1]) : undefined;

  console.log(`Current schema version: ${schemaRegistry.getCurrentVersion()}`);

  try {
    await graphEngine.connect();

    // Apply constraints and indexes
    console.log('\nApplying schema constraints...');
    const constraints = schemaRegistry.generateConstraintCypher();
    for (const stmt of constraints) {
      try {
        await graphEngine.runCypher(stmt);
        console.log(`  OK: ${stmt.slice(0, 80)}...`);
      } catch (err) {
        console.log(`  SKIP: ${(err as Error).message.slice(0, 80)}`);
      }
    }

    console.log('\nApplying schema indexes...');
    const indexes = schemaRegistry.generateIndexCypher();
    for (const stmt of indexes) {
      try {
        await graphEngine.runCypher(stmt);
        console.log(`  OK: ${stmt.slice(0, 80)}...`);
      } catch (err) {
        console.log(`  SKIP: ${(err as Error).message.slice(0, 80)}`);
      }
    }

    // Run migrations if target specified
    if (target && target > schemaRegistry.getCurrentVersion()) {
      console.log(`\nMigrating to version ${target}...`);
      const statements = await schemaRegistry.migrate(target);
      for (const stmt of statements) {
        await graphEngine.runCypher(stmt);
        console.log(`  Executed: ${stmt.slice(0, 80)}...`);
      }
      console.log(`Migration complete. Now at version ${schemaRegistry.getCurrentVersion()}`);
    }

    console.log('\nSchema migration complete.');
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  } finally {
    await graphEngine.disconnect();
  }
}

main();
