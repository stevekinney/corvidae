/**
 * The binding name the host reserves for the runner Durable Object. A caller's `durableObjects`
 * may not use it, and in-isolate helpers read it from `env`.
 */
export const RUNNER_BINDING_NAME = '__WORKERD_TESTING_RUNNER';
