import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp, selectLogger } from './core/configure-app.js';
import { assertEnvironmentSafety } from './core/security/environment-guard.js';

async function bootstrap() {
  const structured = selectLogger();
  const logger = new Logger('Bootstrap');
  // Verify environment segregation before Nest instantiates modules or starts workers/timers.
  for (const finding of assertEnvironmentSafety(process.env)) {
    logger.warn(`[${finding.code}] ${finding.message}`);
  }
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    bodyParser: false,
    logger: structured,
  });

  try {
    // Hardening, observability and CORS are centralized in configureApp (see docs/MVP16A_INFRAESTRUTURA_SEGURANCA.md).
    await configureApp(app);

    const port = process.env.PORT || 3001;
    await app.listen(port);
    logger.log(`API backend ready on port ${port}`);
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

bootstrap().catch((error) => {
  const logger = new Logger('Bootstrap');
  logger.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
