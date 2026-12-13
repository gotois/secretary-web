import type { NextFunction, Request, Response } from 'express';
import { secretaryGateway } from '../../../app/container.ts';
import { buildSubscriptionCalendar, getSubscriptionPeriod } from '../../../helpers/calendar-subscription.ts';

/**
 * Собирает subscription calendar из JSON-RPC представлений Secretary.
 * @param request - HTTP-запрос авторизованного пользователя
 * @param response - HTTP-ответ
 * @param next - следующий Express middleware
 * @returns ответ с ICS или передача ошибки middleware
 */
export default async function calendarSubscriptionController(
  request: Request,
  response: Response,
  next: NextFunction,
): Promise<Response | void> {
  try {
    const referenceDate = new Date();
    const calendarAuth = response.locals?.calendarAuth as
      | {
          accessToken: string;
          subject: string;
          timezone: string;
        }
      | undefined;
    const accessToken = calendarAuth?.accessToken ?? request.user?.access_token;
    if (!accessToken) {
      return response.status(401).send('Authentication required');
    }
    const timeZone = calendarAuth?.timezone ?? request.user?.timezone ?? 'UTC';
    const { start, end } = getSubscriptionPeriod(referenceDate, timeZone);
    const parameters = { start_date: start.toISOString(), end_date: end.toISOString() };
    const [tasksResponse, availabilityResponse] = await Promise.all([
      secretaryGateway.call({
        method: 'show',
        params: parameters,
        accessToken,
        timezone: timeZone,
        accept: 'application/json',
      }),
      secretaryGateway.call({
        method: 'check-slot',
        params: parameters,
        accessToken,
        timezone: timeZone,
        accept: 'application/json',
      }),
    ]);
    const availability = availabilityResponse.result;
    const ruleBusyPeriods = Array.isArray(availability) ? availability
      : availability?.type === 'secretary:FreeBusy' && Array.isArray(availability['secretary:intervals'])
        ? availability['secretary:intervals'].map(interval => ({
          start_date: interval.startTime,
          end_date: interval.endTime,
          type: interval['secretary:fbtype'],
        }))
        : undefined;
    if (tasksResponse.error || availabilityResponse.error || !ruleBusyPeriods) {
      return response.status(502).send('Failed to load subscription events');
    }

    const ics = buildSubscriptionCalendar({
      tasks: tasksResponse.result,
      ruleBusyPeriods,
      start,
      end,
      language: request.user?.language ?? 'en',
      userId: calendarAuth?.subject ?? request.user?.id ?? 0,
    });

    return response
      .set({
        'Content-Disposition': 'inline; filename="calendar.ics"',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': referenceDate.toUTCString(),
      })
      .type('text/calendar')
      .send(ics);
  } catch (error) {
    return next(error);
  }
}
