import { NestFactory } from '@nestjs/core';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module.js';
import { createCorsOptions } from './core/cors-options.js';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule, { rawBody: true });

  try {
    // Lets Docker/Dokploy stop the process cleanly before replacing it during a rollout.
    app.enableShutdownHooks();

    app.setGlobalPrefix('api');

    app.enableCors(createCorsOptions());

    const port = process.env.PORT || 3001;
    await app.listen(port);
    logger.log(`🚀 API backend rodando com sucesso em http://localhost:${port}/api`);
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
