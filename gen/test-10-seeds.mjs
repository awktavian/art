/**
 * Test 10 Random Seeds — Generative Art Refinement
 *
 * This script generates 10 random seeds and analyzes the parameter distributions
 * to identify potential issues in the algorithm.
 *
 * Run: node test-10-seeds.mjs
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PRNG } from './lib/prng.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

// Generate parameters for Spark algorithm
// REFINED: Jan 12, 2026 — raised minimums based on first test batch
export function generateSparkParams(seed) {
    const rng = new PRNG(seed);

    return {
        seed,
        burstCount: rng.int(4, 8),        // was 3-8
        particleCount: rng.int(100, 200), // was 80-200
        connectionDensity: rng.range(0.3, 0.7),
        energyIntensity: rng.range(0.65, 1.0), // was 0.6-1.0
        trailLength: rng.int(4, 8),       // was 3-8
        asymmetry: rng.range(0.2, 0.8)
    };
}

// Generate deterministic seeds by default (pass { random: true } for unseeded exploration)
export function generateSeeds(count = 10, { masterSeed = 'spark-10-seed-audit', random = false } = {}) {
    const seeds = [];
    if (random) {
        for (let i = 0; i < count; i++) {
            seeds.push(Math.random().toString(36).slice(2, 10));
        }
        return seeds;
    }
    const rng = new PRNG(masterSeed);
    for (let i = 0; i < count; i++) {
        let token = '';
        for (let k = 0; k < 8; k++) {
            token += SEED_ALPHABET[rng.int(0, SEED_ALPHABET.length - 1)];
        }
        seeds.push(token);
    }
    return seeds;
}

// Evaluate quality heuristics
export function evaluateParams(params) {
    const issues = [];
    let score = 100;

    // Check for potential issues
    if (params.burstCount <= 3) {
        issues.push('Low burst count may feel sparse');
        score -= 15;
    }

    if (params.particleCount < 100) {
        issues.push('Low particle count may feel empty');
        score -= 10;
    }

    if (params.energyIntensity < 0.7) {
        issues.push('Low energy may feel muted');
        score -= 10;
    }

    if (params.trailLength < 4) {
        issues.push('Short trails may feel abrupt');
        score -= 5;
    }

    if (params.asymmetry < 0.3 || params.asymmetry > 0.7) {
        // Extremes can be interesting, not always bad
    }

    // Positive factors
    if (params.burstCount >= 5 && params.energyIntensity >= 0.8) {
        score += 5; // High energy composition
    }

    if (params.particleCount >= 150) {
        score += 5; // Rich texture
    }

    return { score: Math.max(0, Math.min(100, score)), issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const random = process.argv.includes('--random');
    const seedArgIdx = process.argv.indexOf('--seed');
    const masterSeed = seedArgIdx >= 0 && process.argv[seedArgIdx + 1]
        ? process.argv[seedArgIdx + 1]
        : 'spark-10-seed-audit';

    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('  🔥 SPARK ALGORITHM — 10 SEED TEST');
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('');

    const seeds = generateSeeds(10, { masterSeed, random });
    const results = [];

    seeds.forEach((seed) => {
        const params = generateSparkParams(seed);
        const evaluation = evaluateParams(params);

        results.push({ ...params, ...evaluation });

        const statusIcon = evaluation.score >= 85 ? '✓' : evaluation.score >= 70 ? '○' : '✗';
        const statusColor = evaluation.score >= 85 ? '\x1b[32m' : evaluation.score >= 70 ? '\x1b[33m' : '\x1b[31m';

        console.log(`${statusColor}${statusIcon}\x1b[0m Seed: \x1b[36m${seed}\x1b[0m`);
        console.log(`  Bursts: ${params.burstCount} | Particles: ${params.particleCount} | Energy: ${(params.energyIntensity * 100).toFixed(0)}%`);
        console.log(`  Score: ${evaluation.score}/100`);
        if (evaluation.issues.length > 0) {
            console.log(`  Issues: ${evaluation.issues.join(', ')}`);
        }
        console.log('');
    });

    // Summary statistics
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('  SUMMARY');
    console.log('═══════════════════════════════════════════════════════════════════');

    const avgScore = results.reduce((sum, r) => sum + r.score, 0) / results.length;
    const galleryWorthy = results.filter(r => r.score >= 85).length;
    const acceptable = results.filter(r => r.score >= 70 && r.score < 85).length;
    const needsWork = results.filter(r => r.score < 70).length;

    console.log(`  Average Score: ${avgScore.toFixed(1)}/100`);
    console.log(`  Gallery-worthy (≥85): ${galleryWorthy}/10`);
    console.log(`  Acceptable (70-84): ${acceptable}/10`);
    console.log(`  Needs Work (<70): ${needsWork}/10`);
    console.log('');

    // Parameter ranges
    const avgBursts = results.reduce((sum, r) => sum + r.burstCount, 0) / results.length;
    const avgParticles = results.reduce((sum, r) => sum + r.particleCount, 0) / results.length;
    const avgEnergy = results.reduce((sum, r) => sum + r.energyIntensity, 0) / results.length;

    console.log('  Parameter Averages:');
    console.log(`    Bursts: ${avgBursts.toFixed(1)} (range: 4-8)`);
    console.log(`    Particles: ${avgParticles.toFixed(0)} (range: 100-200)`);
    console.log(`    Energy: ${(avgEnergy * 100).toFixed(0)}% (range: 65-100%)`);
    console.log('');

    // Common issues
    const allIssues = results.flatMap(r => r.issues);
    const issueCounts = {};
    allIssues.forEach(i => issueCounts[i] = (issueCounts[i] || 0) + 1);

    if (Object.keys(issueCounts).length > 0) {
        console.log('  Common Issues:');
        Object.entries(issueCounts)
            .sort((a, b) => b[1] - a[1])
            .forEach(([issue, count]) => {
                console.log(`    - ${issue} (×${count})`);
            });
        console.log('');
    }

    // Refinement recommendations
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('  REFINEMENT RECOMMENDATIONS');
    console.log('═══════════════════════════════════════════════════════════════════');

    if (avgBursts < 5) {
        console.log('  → Consider raising minimum burst count above 4');
    }

    if (avgParticles < 140) {
        console.log('  → Consider raising minimum particle count above 100');
    }

    if (avgEnergy < 0.75) {
        console.log('  → Consider raising minimum energy above 0.65');
    }

    if (galleryWorthy >= 8) {
        console.log('  ✓ Algorithm performing well! 8+/10 gallery-worthy.');
    } else if (galleryWorthy >= 6) {
        console.log('  ○ Algorithm acceptable. Consider minor parameter tuning.');
    } else {
        console.log('  ✗ Algorithm needs work. Review parameter ranges.');
    }

    console.log('');
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log(`  View at: ${pathToFileURL(resolve(HERE, 'test-harness.html')).href}`);
    console.log('═══════════════════════════════════════════════════════════════════');
}
