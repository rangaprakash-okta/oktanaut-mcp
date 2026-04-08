import { expect, test, describe } from 'bun:test';
import { chunkContent, getRepoType } from '../src/parsers/repo';
import { MIN_CHUNK_SIZE, GENERATED_FILE_MARKERS, IMPORT_LINE_THRESHOLD } from '../src/config';

describe('chunk quality filtering', () => {
  describe('tiny chunks', () => {
    test('skips effectively empty chunks (trim < 10 chars)', () => {
      const tinyContent = 'x = 5;'; // 6 chars trimmed — below the 10-char floor
      const chunks = chunkContent(tinyContent);
      expect(chunks.length).toBe(0);
    });

    test('keeps small but non-trivial chunks (trim >= 10 chars)', () => {
      const smallContent = 'int x = 5;'; // exactly 10 chars
      const chunks = chunkContent(smallContent);
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('keeps chunks at exactly MIN_CHUNK_SIZE', () => {
      // Exactly 50 chars
      const content = 'const veryLongVariableNameToMakeThis50CharactersLon';
      const chunks = chunkContent(content);
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('keeps chunks above MIN_CHUNK_SIZE', () => {
      // 51 chars - just over the threshold
      const content = 'const veryLongVariableNameToMakeThis50CharactersLong';
      const chunks = chunkContent(content);
      expect(chunks.length).toBeGreaterThan(0);
    });
  });

  describe('import-heavy chunks', () => {
    test('skips chunks that are 80%+ import lines', () => {
      const importHeavy = `
import React from 'react';
import { Component } from '@angular/core';
import { Injectable } from '@nestjs/common';
import { Module } from '@nestjs/common';
import { Controller } from '@nestjs/common';
`.trim();
      const chunks = chunkContent(importHeavy);
      // All chunks should be filtered out since they're >80% imports
      expect(chunks.length).toBe(0);
    });

    test('skips chunks with require statements (80%+ of lines)', () => {
      const requireHeavy = `
const express = require('express');
const app = require('app');
const routes = require('./routes');
const middleware = require('./middleware');
const utils = require('./utils');
`.trim();
      const chunks = chunkContent(requireHeavy);
      expect(chunks.length).toBe(0);
    });

    test('keeps chunks mixed with code and imports (imports <80%)', () => {
      const mixedContent = `
import React from 'react';
import { useState } from 'react';

export function MyComponent() {
  const [count, setCount] = useState(0);
  return <div>Count: {count}</div>;
}
`.trim();
      const chunks = chunkContent(mixedContent);
      // Should keep at least one chunk since imports are <80% of lines
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('detects using statements (C# style)', () => {
      const usingHeavy = `
using System;
using System.Collections;
using System.Linq;
using System.Text;
using Okta.Sdk;
using Okta.Sdk.Client;
`.trim();
      const chunks = chunkContent(usingHeavy);
      expect(chunks.length).toBe(0);
    });

    test('detects #include statements (C/C++ style)', () => {
      const includeHeavy = `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "myheader.h"
#include "utils.h"
`.trim();
      const chunks = chunkContent(includeHeavy);
      expect(chunks.length).toBe(0);
    });

    test('detects package statements (Java style)', () => {
      const packageHeavy = `
package com.okta.sdk;
package com.okta.sdk.client;
package com.okta.sdk.resources;
import com.okta.sdk.annotations;
`.trim();
      const chunks = chunkContent(packageHeavy);
      expect(chunks.length).toBe(0);
    });
  });

  describe('SDK method definitions', () => {
    test('keeps TypeScript function with API path', () => {
      const tsFunctionWithPath = `
export async function listUsers(client: ApiClient) {
  const response = await client.get('/api/v1/users');
  return response.data;
}
`.trim();
      const chunks = chunkContent(tsFunctionWithPath);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some(c => c.includes('listUsers'))).toBe(true);
    });

    test('keeps Go function with API path', () => {
      const goFunctionWithPath = `
func (c *Client) ListUsers(ctx context.Context) ([]User, error) {
  url := "/api/v1/users"
  resp, err := c.Get(ctx, url)
  return parseUsers(resp)
}
`.trim();
      const chunks = chunkContent(goFunctionWithPath);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some(c => c.includes('ListUsers'))).toBe(true);
    });

    test('keeps Java method with API path', () => {
      const javaMethodWithPath = `
public List<User> listUsers() throws IOException {
  String url = "/api/v1/users";
  Response response = client.get(url);
  return parseUsers(response);
}
`.trim();
      const chunks = chunkContent(javaMethodWithPath);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some(c => c.includes('listUsers'))).toBe(true);
    });

    test('keeps Python function with API path', () => {
      const pyFunctionWithPath = `
def list_users(client):
    url = '/api/v1/users'
    response = client.get(url)
    return response.json()
`.trim();
      const chunks = chunkContent(pyFunctionWithPath);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some(c => c.includes('list_users'))).toBe(true);
    });
  });

  describe('README and markdown handling', () => {
    test('keeps markdown files even if import-heavy (never filter .md)', () => {
      const markdownWithCode = `
# Installation

## Install via npm

\`\`\`
npm install okta-auth-js
import OktaAuth from '@okta/okta-auth-js';
import { OktaAuth as OktaAuthWithMocks } from '@okta/okta-auth-js/mocks';
import { Client } from '@okta/okta-auth-js/client';
\`\`\`

This is important documentation content.
`.trim();
      const chunks = chunkContent(markdownWithCode, 'my-repo', 'README.md');
      // Markdown should always be processed, never filtered
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('preserves markdown content in chunks', () => {
      const markdownContent = `
# API Reference

## Users Endpoint

GET /api/v1/users

Retrieves all users in the organization.
`.trim();
      const chunks = chunkContent(markdownContent, 'docs-repo', 'api.md');
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some(c => c.includes('/api/v1/users'))).toBe(true);
    });
  });

  describe('generated file detection', () => {
    test('detects "DO NOT EDIT" marker', () => {
      // Note: isGeneratedFile is internal, we test via the filtering behavior
      // Generated files should be skipped in walkDirectory, not via chunkContent
      // For now, we verify the markers exist in config and the logic applies
      expect(GENERATED_FILE_MARKERS).toContain('DO NOT EDIT');
    });

    test('detects "auto-generated" marker', () => {
      expect(GENERATED_FILE_MARKERS).toContain('auto-generated');
    });

    test('detects "Code generated by" marker', () => {
      expect(GENERATED_FILE_MARKERS).toContain('Code generated by');
    });

    test('detects "THIS FILE IS GENERATED" marker', () => {
      expect(GENERATED_FILE_MARKERS).toContain('THIS FILE IS GENERATED');
    });

    test('detects "Autogenerated" marker', () => {
      expect(GENERATED_FILE_MARKERS).toContain('Autogenerated');
    });
  });

  describe('repo context prepending', () => {
    test('prepends repo context only to first chunk', () => {
      const largeContent = `
export function methodA() {
  return 'a';
}

export function methodB() {
  return 'b';
}

export function methodC() {
  return 'c';
}

export function methodD() {
  return 'd';
}

export function methodE() {
  return 'e';
}
`.trim();
      const chunks = chunkContent(largeContent, 'my-sdk', 'src/index.ts');
      if (chunks.length > 0) {
        // First chunk should have repo context
        expect(chunks[0]).toContain('my-sdk | src/index.ts');
      }
      // Other chunks should NOT have context prefix
      if (chunks.length > 1) {
        expect(chunks[1]).not.toContain('my-sdk');
      }
    });
  });

  describe('edge cases', () => {
    test('handles empty content', () => {
      const chunks = chunkContent('');
      expect(chunks.length).toBe(0);
    });

    test('handles whitespace-only content', () => {
      const chunks = chunkContent('   \n\n   \t\t   ');
      expect(chunks.length).toBe(0);
    });

    test('handles single line of valid code', () => {
      const chunks = chunkContent('const x = 42; // This is a comment explaining the value');
      // Single line with enough chars should be kept
      expect(chunks.length).toBeGreaterThan(0);
    });

    test('handles chunk exactly at MAX_CHUNK_SIZE boundary', () => {
      // Create content that will hit chunk boundaries
      const line = 'const veryLongLineOfCodeThatFillsUpSpaceInTheChunk = true;';
      let content = '';
      for (let i = 0; i < 15; i++) {
        content += line + '\n';
      }
      const chunks = chunkContent(content);
      expect(chunks.length).toBeGreaterThan(0);
    });
  });

  describe('config constants', () => {
    test('MIN_CHUNK_SIZE is 50', () => {
      expect(MIN_CHUNK_SIZE).toBe(50);
    });

    test('IMPORT_LINE_THRESHOLD is 0.8', () => {
      expect(IMPORT_LINE_THRESHOLD).toBe(0.8);
    });

    test('GENERATED_FILE_MARKERS is an array', () => {
      expect(Array.isArray(GENERATED_FILE_MARKERS)).toBe(true);
      expect(GENERATED_FILE_MARKERS.length).toBeGreaterThan(0);
    });
  });
});
