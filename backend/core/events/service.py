import uuid

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from core.infrastructure.database import get_async_session_maker

from .dispatcher import EventDispatcher
from .repository import EventRepository
from .schemas import EmitEventSchema


class EventService:
    def __init__(self, db_session: AsyncSession) -> None:
        self.db = db_session
        self.repository = EventRepository(db_session)

    async def create_event(
        self,
        *,
        event_schema: EmitEventSchema,
    ) -> uuid.UUID:
        from .models import Event

        event_model = Event.create(
            event_type=event_schema.event_type,
            aggregate_type=event_schema.aggregate_type,
            aggregate_id=event_schema.aggregate_id,
            payload=event_schema.payload,
        )
        # Flush assigns the durable event id before we hand work off to the dispatcher.
        self.repository.add(event_model)
        await self.db.flush()
        return event_model.id


async def emit_event(*, event: EmitEventSchema) -> None:
    async with get_async_session_maker()() as db_session:
        event_service = EventService(db_session=db_session)
        event_id = await event_service.create_event(event_schema=event)
        await db_session.commit()

    # Dispatch runs after the event row is committed so the handler always starts
    # from durable state, not request-scoped ORM objects.
    # Await inline so AWS Lambda does not freeze the execution environment before
    # dispatch finishes. EventDispatcher catches all handler errors internally.
    dispatcher = EventDispatcher()
    await dispatcher.dispatch_event_for_handling(event_id)
    logger.debug("Event handled: {}", event_id)
