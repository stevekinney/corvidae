#!/usr/bin/env node
// Prints a new VAPID key pair to standard output and writes nothing anywhere else.
import { generateVapidKeys } from './generate-keys.ts';

process.stdout.write(JSON.stringify(await generateVapidKeys()) + '\n');
