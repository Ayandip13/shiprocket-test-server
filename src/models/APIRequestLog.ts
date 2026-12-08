import mongoose, { Schema, Document } from 'mongoose';

export interface IAPIRequestLog extends Document {
  provider: 'mock' | 'shiprocket' | 'porter';
  endpoint: string;
  httpMethod: string;
  redactedRequestData?: unknown;
  redactedResponseData?: unknown;
  httpStatus?: number;
  responseDurationMs: number;
  correlationId: string;
  errorCategory?: string;
  errorMessage?: string;
  timestamp: Date;
}

const apiRequestLogSchema = new Schema<IAPIRequestLog>(
  {
    provider: { type: String, enum: ['mock', 'shiprocket', 'porter'], required: true, index: true },
    endpoint: { type: String, required: true, index: true },
    httpMethod: { type: String, required: true },
    redactedRequestData: { type: Schema.Types.Mixed },
    redactedResponseData: { type: Schema.Types.Mixed },
    httpStatus: { type: Number },
    responseDurationMs: { type: Number, required: true },
    correlationId: { type: String, required: true, index: true },
    errorCategory: { type: String },
    errorMessage: { type: String },
    timestamp: { type: Date, default: Date.now, index: true },
  },
  { timestamps: false }
);

export const APIRequestLog = mongoose.model<IAPIRequestLog>('APIRequestLog', apiRequestLogSchema);

