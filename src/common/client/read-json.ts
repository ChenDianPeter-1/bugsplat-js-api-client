import { BugSplatApiError, BugSplatRateLimitError, BugSplatResponse } from './api-client';

export interface ReadJsonOptions {
    context?: string;
    subject?: string;
}

/**
 * Parses a response body as JSON while preserving HTTP status information. A 429 is rejected as a
 * BugSplatRateLimitError before parsing (rate limiters often answer with an empty body), and any
 * other non-JSON body — such as a proxy HTML error page or an empty 200/204/502 — is rejected as a
 * BugSplatApiError with the status and a bounded snippet instead of leaking a bare SyntaxError.
 */
export async function readJson<T>(
    response: BugSplatResponse<T>,
    options: ReadJsonOptions = {}
): Promise<T> {
    if (response.status === 429) {
        const retryAfterSeconds = parseRetryAfter(response.headers);
        const retry = retryAfterSeconds ? `, retry after ${retryAfterSeconds} seconds` : '';
        const message = options.context
            ? `${options.context}, too many requests${retry}`
            : `Too many requests${retry}`;
        throw new BugSplatRateLimitError(message, response.status, retryAfterSeconds);
    }

    try {
        return await response.json();
    } catch {
        const body = typeof response.text === 'function'
            ? await response.text().catch(() => '')
            : '';
        const snippet = body.trim().slice(0, 200);
        const detail = snippet || 'the response body was empty';
        const subject = options.subject ?? 'the endpoint';
        const prefix = options.context ? `${options.context}, ` : '';
        throw new BugSplatApiError(
            `${prefix}${subject} returned status ${response.status} and a response that isn't JSON: ${detail}`,
            response.status
        );
    }
}

/** Retry-After is either a delay in seconds or an HTTP date; only the former is worth reporting. */
export function parseRetryAfter(headers: Headers | undefined): number | undefined {
    const value = Number(headers?.get('retry-after'));
    return Number.isFinite(value) && value > 0 ? value : undefined;
}
