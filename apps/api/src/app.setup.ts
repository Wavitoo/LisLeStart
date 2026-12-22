import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import { BadRequestException, ValidationPipe, type ValidationError } from "@nestjs/common";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from "@nestjs/swagger";
import { SESSION_COOKIE } from "./auth/access";
import { EVIDENCE_HARD_MAX_BYTES } from "./disputes/disputes.config";

export interface FieldError {
  field: string;
  message: string;
}

/** Une erreur par champ, pour que le formulaire l'affiche à côté du bon champ. */
export function toFieldErrors(errors: ValidationError[], parent = ""): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const own = Object.entries(error.constraints ?? {}).map(([rule, message]) => ({
      field,
      message: rule === "whitelistValidation" ? "Champ inconnu." : message,
    }));
    return [...own, ...toFieldErrors(error.children ?? [], field)];
  });
}

/** Réglages communs à l'API et aux tests de bout en bout. */
export async function configureApp(app: NestFastifyApplication): Promise<void> {
  await app.register(fastifyCookie);
  // Envoi de fichiers (preuves de litige, #44) : seule la route d'envoi lit le flux, avec ses
  // propres limites (plus strictes) ; ici, des plafonds absolus pour toute requête multipart
  await app.register(fastifyMultipart, {
    throwFileSizeLimit: false,
    limits: {
      fileSize: EVIDENCE_HARD_MAX_BYTES,
      files: 1,
      parts: 2,
      fields: 1,
      fieldSize: 256,
      fieldNameSize: 32,
      headerPairs: 20,
    },
  });
  // Import de fichiers (#47) : un corps text/csv reste un flux brut, lu par la route avec sa
  // taille maximale (aucune analyse ni mise en mémoire par Fastify). Aucune autre route ne
  // l'accepte : elles répondent 415 comme avant.
  app
    .getHttpAdapter()
    .getInstance()
    .addContentTypeParser("text/csv", (_request, payload, done) => done(null, payload));
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new BadRequestException({
          statusCode: 400,
          message: "Certains champs sont invalides.",
          errors: toFieldErrors(errors),
        }),
    }),
  );
}

/** Document OpenAPI servi sur /docs ; construit ici pour que les tests vérifient le même. */
export function createOpenApiDocument(app: NestFastifyApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle("LisLeStart API")
    .setDescription("Tournois, pronostics et Pick'em")
    .setVersion("0.1.0")
    .addCookieAuth(SESSION_COOKIE)
    .build();
  return SwaggerModule.createDocument(app, config);
}
