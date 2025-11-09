// src/logger.ts

/**
 * Abstraction levels define how deep into the system you want to log.
 * Higher numbers = more detailed/internal operations.
 * Set LOG_LEVEL to control what gets logged (logs at or below this level are shown).
 */
export enum LogLevel {
  /** Core system lifecycle (DO init, boot, fatal errors) */
  SYSTEM = 0,
  /** Agency-level operations (message bus, registry) */
  AGENCY = 1,
  /** Agent-level operations (tick, program execution, commitment execution) */
  AGENT = 2,
  /** Capability execution and effects */
  CAPABILITY = 3,
  /** Internal details (beliefs, DSL parsing, state mutations) */
  INTERNAL = 4,
  /** Everything disabled */
  SILENT = 99,
}

export interface LoggerOptions {
  /** Maximum abstraction level to log (logs at or below this are shown) */
  maxLevel?: LogLevel;
  prefix?: string;
}

export class Logger {
  private maxLevel: LogLevel;
  private prefix: string;

  constructor(options: LoggerOptions = {}) {
    this.maxLevel = options.maxLevel ?? this.detectLogLevel();
    this.prefix = options.prefix ?? "";
  }

  private detectLogLevel(): LogLevel {
    // Check environment variable
    if (typeof process !== "undefined" && process.env?.LOG_LEVEL) {
      const envLevel = process.env.LOG_LEVEL.toUpperCase();
      if (envLevel in LogLevel && typeof LogLevel[envLevel as keyof typeof LogLevel] === "number") {
        return LogLevel[envLevel as keyof typeof LogLevel] as LogLevel;
      }
      // Also support numeric values
      const numLevel = parseInt(process.env.LOG_LEVEL, 10);
      if (!isNaN(numLevel)) return numLevel as LogLevel;
    }
    
    // Default to AGENT level (shows system + agency + agent operations)
    return LogLevel.AGENT;
  }

  setMaxLevel(level: LogLevel) {
    this.maxLevel = level;
  }

  /** Log at a specific abstraction level */
  at(level: LogLevel, message: string, ...args: any[]) {
    if (level <= this.maxLevel) {
      this.doLog(false, message, ...args);
    }
  }

  /** Convenience: log at SYSTEM level */
  system(message: string, ...args: any[]) {
    this.at(LogLevel.SYSTEM, message, ...args);
  }

  /** Convenience: log at AGENCY level */
  agency(message: string, ...args: any[]) {
    this.at(LogLevel.AGENCY, message, ...args);
  }

  /** Convenience: log at AGENT level */
  agent(message: string, ...args: any[]) {
    this.at(LogLevel.AGENT, message, ...args);
  }

  /** Convenience: log at CAPABILITY level */
  capability(message: string, ...args: any[]) {
    this.at(LogLevel.CAPABILITY, message, ...args);
  }

  /** Convenience: log at INTERNAL level */
  internal(message: string, ...args: any[]) {
    this.at(LogLevel.INTERNAL, message, ...args);
  }

  /** Always log errors (uses console.error) */
  error(message: string, ...args: any[]) {
    this.doLog(true, message, ...args);
  }

  private doLog(isError: boolean, message: string, ...args: any[]) {
    const timestamp = new Date().toISOString();
    const prefix = this.prefix ? `[${this.prefix}] ` : "";
    const fullMessage = `${timestamp} ${prefix}${message}`;
    
    if (isError) {
      console.error(fullMessage, ...args);
    } else {
      console.log(fullMessage, ...args);
    }
  }

  /** Create a child logger with an additional prefix */
  child(prefix: string): Logger {
    const childPrefix = this.prefix ? `${this.prefix}.${prefix}` : prefix;
    return new Logger({ maxLevel: this.maxLevel, prefix: childPrefix });
  }
}

// Global logger instance
export const logger = new Logger();

// Factory function for creating component-specific loggers
export function createLogger(prefix: string, maxLevel?: LogLevel): Logger {
  return new Logger({ prefix, maxLevel });
}
