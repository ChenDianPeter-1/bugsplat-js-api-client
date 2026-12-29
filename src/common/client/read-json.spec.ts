import { BugSplatApiError, BugSplatResponse } from '@common';
import { parseRetryAfter, readJson } from './read-json';

describe('readJson', () => {
    it('should return parsed JSON when response body is valid JSON', async () => {
        const expected = { hello: 'world' };
        const response = createResponse(200, () => Promise.resolve(expected), () => Promise.resolve(JSON.stringify(expected)));

        const result = await readJson(response);

        expect(result).toEqual(expected);
    });

    it('should reject an empty 429 as BugSplatRateLimitError with retryAfterSeconds', async () => {
        const response = createUnparseableResponse(429, '', new Headers({ 'Retry-After': '45' }));

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            name: 'BugSplatRateLimitError',
            isRateLimitError: true,
            isApiError: true,
            status: 429,
            retryAfterSeconds: 45,
            message: 'Too many requests, retry after 45 seconds'
        }));
    });

    it('should reject a 429 without Retry-After as BugSplatRateLimitError without retry hint', async () => {
        const response = createUnparseableResponse(429, '');

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            isRateLimitError: true,
            status: 429,
            retryAfterSeconds: undefined,
            message: 'Too many requests'
        }));
    });

    it('should reject a 429 with an HTML body as BugSplatRateLimitError', async () => {
        const response = createUnparseableResponse(429, '<html>Rate limited</html>');

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            isRateLimitError: true,
            status: 429
        }));
    });

    it('should reject a 429 with a JSON body as BugSplatRateLimitError before parsing', async () => {
        const jsonSpy = jasmine.createSpy('json').and.resolveTo({ message: 'Too many requests' });
        const response = createResponse(429, jsonSpy, () => Promise.resolve('{"message":"Too many requests"}'), new Headers({ 'retry-after': '12' }));

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            isRateLimitError: true,
            status: 429,
            retryAfterSeconds: 12
        }));
        expect(jsonSpy).not.toHaveBeenCalled();
    });

    it('should reject an HTML 502 as BugSplatApiError with status and body snippet', async () => {
        const response = createUnparseableResponse(502, '  <html>Bad Gateway</html>  ');

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            name: 'BugSplatApiError',
            isApiError: true,
            status: 502,
            message: 'the endpoint returned status 502 and a response that isn\'t JSON: <html>Bad Gateway</html>'
        }));
    });

    it('should truncate long non-JSON response snippets to 200 characters', async () => {
        const longBody = 'x'.repeat(250);
        const response = createUnparseableResponse(502, longBody);

        const error = await readJson(response).catch((err) => err) as BugSplatApiError;

        expect(error).toBeInstanceOf(BugSplatApiError);
        expect(error.status).toBe(502);
        expect(error.message).toBe(`the endpoint returned status 502 and a response that isn't JSON: ${'x'.repeat(200)}`);
    });

    it('should reject an empty 200 as BugSplatApiError with status 200', async () => {
        const response = createUnparseableResponse(200, '');

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            isApiError: true,
            status: 200,
            message: 'the endpoint returned status 200 and a response that isn\'t JSON: the response body was empty'
        }));
    });

    it('should reject an empty 204 as BugSplatApiError with status 204', async () => {
        const response = createUnparseableResponse(204, '   ');

        await expectAsync(readJson(response)).toBeRejectedWith(jasmine.objectContaining({
            isApiError: true,
            status: 204,
            message: 'the endpoint returned status 204 and a response that isn\'t JSON: the response body was empty'
        }));
    });

    it('should handle missing or rejecting text() when body is not JSON', async () => {
        const responseWithoutText = {
            status: 503,
            body: null,
            json: () => Promise.reject(new SyntaxError('Unexpected end of JSON input')),
        } as unknown as BugSplatResponse;

        await expectAsync(readJson(responseWithoutText)).toBeRejectedWith(jasmine.objectContaining({
            isApiError: true,
            status: 503,
            message: 'the endpoint returned status 503 and a response that isn\'t JSON: the response body was empty'
        }));

        const responseWithFailingText = createResponse(
            504,
            () => Promise.reject(new SyntaxError('Unexpected end of JSON input')),
            () => Promise.reject(new Error('stream closed'))
        );

        await expectAsync(readJson(responseWithFailingText)).toBeRejectedWith(jasmine.objectContaining({
            isApiError: true,
            status: 504,
            message: 'the endpoint returned status 504 and a response that isn\'t JSON: the response body was empty'
        }));
    });

    it('should format messages using context and subject options', async () => {
        const response = createUnparseableResponse(502, '<html>Oops</html>');

        await expectAsync(readJson(response, {
            context: 'Could not authenticate',
            subject: 'the authorize endpoint',
        })).toBeRejectedWith(jasmine.objectContaining({
            isApiError: true,
            status: 502,
            message: 'Could not authenticate, the authorize endpoint returned status 502 and a response that isn\'t JSON: <html>Oops</html>'
        }));
    });
});

describe('parseRetryAfter', () => {
    it('should parse positive numeric seconds case-insensitively', () => {
        expect(parseRetryAfter(new Headers({ 'Retry-After': '120' }))).toBe(120);
        expect(parseRetryAfter(new Headers({ 'retry-after': '5' }))).toBe(5);
    });

    it('should return undefined for missing, non-positive, or HTTP-date values', () => {
        expect(parseRetryAfter(undefined)).toBeUndefined();
        expect(parseRetryAfter(new Headers())).toBeUndefined();
        expect(parseRetryAfter(new Headers({ 'retry-after': '0' }))).toBeUndefined();
        expect(parseRetryAfter(new Headers({ 'retry-after': '-10' }))).toBeUndefined();
        expect(parseRetryAfter(new Headers({ 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }))).toBeUndefined();
    });
});

function createResponse<T>(
    status: number,
    json: () => Promise<T>,
    text: () => Promise<string>,
    headers = new Headers()
): BugSplatResponse<T> {
    return { status, body: null, headers, json, text };
}

function createUnparseableResponse(
    status: number,
    text: string,
    headers = new Headers()
): BugSplatResponse {
    return createResponse(
        status,
        () => Promise.reject(new SyntaxError('Unexpected end of JSON input')),
        () => Promise.resolve(text),
        headers
    );
}
