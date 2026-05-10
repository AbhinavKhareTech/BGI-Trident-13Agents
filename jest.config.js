/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testMatch: ['**/*.test.ts'],
  collectCoverageFrom: ['src/**/*.ts', '!src/index.ts', '!src/**/index.ts'],
  coverageDirectory: 'coverage',
  coverageThreshold: { global: { branches: 60, functions: 70, lines: 70, statements: 70 } },
  moduleNameMapper: {
    '^@core/(.*)$': '<rootDir>/src/core/$1',
    '^@ingestion/(.*)$': '<rootDir>/src/ingestion/$1',
    '^@intelligence/(.*)$': '<rootDir>/src/intelligence/$1',
    '^@runtime/(.*)$': '<rootDir>/src/runtime/$1',
    '^@api/(.*)$': '<rootDir>/src/api/$1',
    '^@adapters/(.*)$': '<rootDir>/src/adapters/$1',
    '^@testing/(.*)$': '<rootDir>/src/testing/$1',
    '^@config/(.*)$': '<rootDir>/config/$1',
  },
};
