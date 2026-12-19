#pragma once
#include <stdint.h>
#include <stddef.h>

// A handle has one owner. Serialize all access and close exactly once.
// Inputs are UTF-8 spans valid for the duration of the call. Copy the
// returned UTF-8 JSON before the next step or close. NULL signals failure.
typedef struct TurnHandle TurnHandle;
uint32_t turn_default_steps(void);
TurnHandle *turn_open(uint32_t steps, const char *catalog, size_t length);
const char *turn_step(TurnHandle *handle, const char *receipt, size_t length);
void turn_close(TurnHandle *handle);
