import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import {
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiExtraModels,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import type { AuthUser } from "@lislestart/shared";
import { CurrentUser, SESSION_COOKIE } from "../auth/access";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ApiScheduleErrors } from "../schedule/openapi";
import {
  DeviceDto,
  InboxPageDto,
  MarkReadDto,
  MarkReadResponseDto,
  NotificationSocketEventDto,
  RegisterDeviceDto,
  UnreadCountDto,
} from "./dto/notifications.dto";
import {
  deviceIdSchema,
  inboxQuerySchema,
  markReadSchema,
  registerDeviceSchema,
  type InboxQueryInput,
  type MarkReadInput,
  type RegisterDeviceInput,
} from "./notifications.schemas";
import { NotificationsService, type DeviceView, type InboxPage } from "./notifications.service";

/** Limite par client (adresse IP, comme la limite générale), plus stricte que celle-ci. */
const INBOX_THROTTLE = { default: { limit: 60, ttl: 60_000 } };
const DEVICE_THROTTLE = { default: { limit: 10, ttl: 60_000 } };

/**
 * Boîte de réception (#46). Chaque utilisateur ne lit et ne modifie QUE ses notifications :
 * l'identifiant vient toujours de la session, jamais de la requête.
 */
@ApiTags("notifications")
@ApiCookieAuth(SESSION_COOKIE)
@ApiExtraModels(NotificationSocketEventDto)
@Throttle(INBOX_THROTTLE)
@Controller("notifications")
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({
    summary: "Mes notifications (plus récentes d'abord)",
    description:
      "Pagination par curseur (`nextCursor`). `unread=true` : non lues seulement. En temps " +
      "réel, la même notification arrive par l'événement Socket.IO `notification:new` (charge " +
      "utile NotificationSocketEventDto), dans la salle privée de l'utilisateur.",
  })
  @ApiQuery({ name: "unread", required: false, enum: ["true", "false"] })
  @ApiQuery({ name: "cursor", required: false, example: "clxnotif1" })
  @ApiQuery({ name: "limit", required: false, example: 20, description: "1 à 50, 20 par défaut." })
  @ApiOkResponse({ type: InboxPageDto })
  @ApiScheduleErrors(400, 401, 429)
  list(
    @Query(new ZodValidationPipe(inboxQuerySchema)) query: InboxQueryInput,
    @CurrentUser() user: AuthUser,
  ): Promise<InboxPage> {
    return this.notifications.inbox(user, query);
  }

  @Get("unread-count")
  @ApiOperation({ summary: "Nombre de notifications non lues" })
  @ApiOkResponse({ type: UnreadCountDto })
  @ApiScheduleErrors(401, 429)
  unreadCount(@CurrentUser() user: AuthUser): Promise<{ unreadCount: number }> {
    return this.notifications.unreadCount(user);
  }

  @Post("read")
  @HttpCode(200)
  @ApiOperation({
    summary: "Marque des notifications comme lues",
    description:
      "`ids` (ses notifications seulement : un identifiant d'un autre utilisateur est ignoré) " +
      "ou `all: true`. Idempotent.",
  })
  @ApiBody({
    type: MarkReadDto,
    examples: { ids: { value: { ids: ["clxnotif1"] } }, tout: { value: { all: true } } },
  })
  @ApiOkResponse({ type: MarkReadResponseDto })
  @ApiScheduleErrors(400, 401, 429)
  markRead(
    @Body(new ZodValidationPipe(markReadSchema)) body: MarkReadInput,
    @CurrentUser() user: AuthUser,
  ): Promise<{ updated: number; unreadCount: number }> {
    return this.notifications.markRead(user, body);
  }
}

/** Appareils pour le push (#46). Le jeton n'est jamais renvoyé. */
@ApiTags("notifications")
@ApiCookieAuth(SESSION_COOKIE)
@Throttle(DEVICE_THROTTLE)
@Controller("devices")
export class DevicesController {
  constructor(private readonly notifications: NotificationsService) {}

  @Post()
  @ApiOperation({
    summary: "Enregistre l'appareil de l'utilisateur pour le push",
    description:
      "Au plus 5 appareils par utilisateur : au-delà, le moins récemment vu est retiré. Un " +
      "jeton déjà connu (téléphone qui change de compte) est rattaché à l'utilisateur connecté. " +
      "Le push n'est envoyé que si le serveur l'active (PUSH_ENABLED).",
  })
  @ApiBody({ type: RegisterDeviceDto })
  @ApiCreatedResponse({ type: DeviceDto })
  @ApiScheduleErrors(400, 401, 429)
  register(
    @Body(new ZodValidationPipe(registerDeviceSchema)) body: RegisterDeviceInput,
    @CurrentUser() user: AuthUser,
  ): Promise<DeviceView> {
    return this.notifications.registerDevice(user, body);
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({
    summary: "Retire un appareil (à la déconnexion de l'application)",
    description: "Seulement ses propres appareils : celui d'un autre utilisateur donne 404.",
  })
  @ApiNoContentResponse({ description: "Appareil retiré : il ne reçoit plus de push." })
  @ApiScheduleErrors(400, 401, 404, 429)
  async remove(
    @Param("id", new ZodValidationPipe(deviceIdSchema)) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.notifications.deleteDevice(user, id);
  }
}
