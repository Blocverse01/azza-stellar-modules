import { Logtail } from '@logtail/node';
import env from '@/constants/env';
import { applyLogSanitizer, sanitizeLogMetadata } from './sanitize';

export type LogtailLogLevel = 'debug' | 'info' | 'warn' | 'error';
export { applyLogSanitizer, sanitizeLogMetadata, SENSITIVE_LOG_KEYS } from './sanitize';

let logger: Logtail | undefined;

export const getLogger = () => {
    if (!logger) {
        logger = applyLogSanitizer(
            new Logtail(env.LOG_TAIL_SOURCE_TOKEN, {
                sendLogsToConsoleOutput:
                    env.NODE_ENV === 'development' ||
                    env.NODE_ENV === 'test' ||
                    process.env.LOGS_TO_CONSOLE === 'true',
                ignoreExceptions: true,
                ...(env.NODE_ENV === 'development' || env.NODE_ENV === 'test'
                    ? { endpoint: 'http://localhost:0' } // silently drops all network sends
                    : {}),
            })
        );
    }

    return logger;
};

// Use this function to log messages synchronously, necessary for silencing missing await warnings
export function logSync(level: LogtailLogLevel, message: string, context?: object) {
    const safeContext =
        context === undefined ? context : (sanitizeLogMetadata(context) as object | undefined);
    getLogger()
        // eslint-disable-next-line no-unexpected-multiline
        [level](message, safeContext)
        .then(() => {
            // Handle any post-logging operations if necessary
        })
        .catch((err) => {
            console.error(`Logging error: ${err}`);
        });
}

export default getLogger();
