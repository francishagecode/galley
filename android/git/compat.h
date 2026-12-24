// What Git expects of the system's C library and Android's doesn't have.
#pragma once
#include <pthread.h>

// Android has no way to cancel a thread, so nothing to hold off.
#define PTHREAD_CANCEL_DISABLE 1
#define pthread_setcancelstate(state, oldstate) ((void)(state), (void)(oldstate), 0)
