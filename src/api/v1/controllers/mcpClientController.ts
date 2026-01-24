import { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import CustomError from '@/classes/CustomError';
import { callMcpClient } from '@/mcp-client';

const requestSchema = z.object({
  prompt: z.string().min(1, 'Prompt cannot be empty'),
  timezone: z.string().optional().default('Europe/Helsinki'),
});

const callTool = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { prompt, timezone } = requestSchema.parse(req.body);
    const result = await callMcpClient(`${prompt}\nTimezone: ${timezone}`);
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(
        new CustomError(
          'Invalid request body: ' +
            error.issues.map((issue) => issue.message).join(', '),
          400,
        ),
      );
    } else {
      const isProduction = process.env.NODE_ENV === 'production';
      const errorMessage = isProduction
        ? 'Internal server error'
        : (error as Error).message;
      next(new CustomError(errorMessage, 500));
    }
  }
};

export { callTool };
