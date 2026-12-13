import type { Request, Response } from 'express';
import { SERVER } from '#env';

/**
 * Возвращает публичный адрес Web в текстовом формате sitemap.
 * @param _request - Публичный запрос без сессии.
 * @param response - Текстовый ответ Web.
 */
export default (_request: Request, response: Response): void => {
  response.type('text/plain').send(new URL('/', SERVER.HOST).href);
};
