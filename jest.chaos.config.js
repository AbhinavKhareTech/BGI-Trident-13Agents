/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src/testing'],
  testMatch: ['**/chaos/**/*.test.ts'],
  testTimeout: 30000,
  moduleNameMapper: {
    '^@core/(.*)$': '<rootDir>/src/core/$1',
    '^@intelligence/(.*)$': '<rootDir>/src/intelligence/$1',
    '^@testing/(.*)$': '<rootDir>/src/testing/$1',
    '^@config/(.*)$': '<rootDir>/config/$1',
  },
};
